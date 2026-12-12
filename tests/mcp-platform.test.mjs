import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import test from "node:test";
import { promisify } from "node:util";

// 隔离用户公共规则根目录，避免测试进程读取本机真实 ~/.team-work/rules
process.env.HOME = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-test-home-"));

import { createDispatcher } from "../mcp/dispatcher.mjs";
import { buildDispatchLabel } from "../mcp/label.mjs";
import { createMcpLogger } from "../mcp/logger.mjs";
import { AcpClient } from "../mcp/platforms/acp-client.mjs";
import { defaultCheckTwBinary, DshAcpPlatform } from "../mcp/platforms/dsh-acp.mjs";
import { PlatformRegistry } from "../mcp/platforms/registry.mjs";
import { createMcpServer } from "../mcp/server.mjs";
import { executeParsedCommand, readTerminalDispatchRecord, tw as rawTw } from "../runtime-v3/cli.mjs";
import { nativeInvocation, withTerminalConfig } from "../runtime-v3/domain/caller-context.mjs";
import { parseCommand } from "../runtime-v3/help/parse.mjs";
import { FIX_POLICY, FIX_WORKFLOW, makeProject } from "./support/v3-fixtures.mjs";

const execFileAsync = promisify(execFile);

function createDuplexPair() {
  const c2s = new PassThrough();
  const s2c = new PassThrough();
  const wrap = (inStream, outStream, peer) => {
    const closeCbs = [];
    let closed = false;
    const fireClose = () => {
      if (closed) return;
      closed = true;
      for (const fn of closeCbs) fn();
    };
    inStream.on("end", () => {
      outStream.destroy();
      inStream.destroy();
      fireClose();
    });
    inStream.on("close", fireClose);
    outStream.on("close", fireClose);
    return {
      on: (ev, fn) => (ev === "close" ? closeCbs.push(fn) : inStream.on(ev, fn)),
      once: (ev, fn) => (ev === "drain" ? outStream.once("drain", fn) : inStream.once(ev, fn)),
      off: (ev, fn) => (ev === "drain" ? outStream.off?.(ev, fn) : inStream.off?.(ev, fn)),
      write: (data) => outStream.write(data),
      end: (cb) => {
        outStream.end(() => {
          outStream.destroy();
          inStream.destroy();
          peer.destroy();
          fireClose();
          cb?.();
        });
      },
      destroy: () => {
        inStream.destroy();
        outStream.destroy();
        fireClose();
      },
      get destroyed() {
        return outStream.destroyed || inStream.destroyed;
      },
    };
  };
  return {
    client: wrap(s2c, c2s, c2s),
    server: wrap(c2s, s2c, s2c),
  };
}

/**
 * 构建支持 Mock ACP + 4 个通用 dsh/* 扩展 RPC 的服务端，记录全部请求顺序。
 */
function startMockDshSocketServer({
  tiersConfig = {
    found: true,
    profile: "web",
    id: "team-work-dsh",
    revision: 1,
    value: {
      tiers: {
        junior: { provider: "mock-p", model: "mock-j" },
        senior: { provider: "mock-p", model: "mock-s" },
        expert: { provider: "mock-p", model: "mock-e" },
      },
    },
  },
  failSetModelOn = null,
  statusBySession = new Map(),
  onConfigure = null,
  onInitialize = null,
  onSessionNew = null,
  onPrompt = null,
} = {}) {
  const { client, server } = createDuplexPair();
  const decoder = new StringDecoder("utf8");
  let buf = "";
  const calls = [];
  const activeSessions = new Set();
  let sessionSeq = 0;

  const send = (obj) => server.write(JSON.stringify(obj) + "\n");

  server.on("data", (chunk) => {
    buf += decoder.write(chunk);
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (!Object.hasOwn(msg, "method")) continue;
      calls.push({ method: msg.method, params: msg.params });

      if (msg.method === "dsh/configure_connection") {
        void Promise.resolve(onConfigure?.(msg.params)).then(
          (res) => send({ jsonrpc: "2.0", id: msg.id, result: res ?? { ok: true, ...msg.params } }),
          (err) => send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: String(err?.message ?? err) } }),
        );
      } else if (msg.method === "dsh/get_plugin_config") {
        send({ jsonrpc: "2.0", id: msg.id, result: tiersConfig });
      } else if (msg.method === "initialize") {
        void Promise.resolve(onInitialize?.(msg.params)).then(
          (res) => send({ jsonrpc: "2.0", id: msg.id, result: res ?? { protocolVersion: 1 } }),
          (err) => send({ jsonrpc: "2.0", id: msg.id, error: { code: -32005, message: String(err?.message ?? err) } }),
        );
      } else if (msg.method === "session/new") {
        void Promise.resolve(onSessionNew?.(msg.params)).then(() => {
          const sid = `acp-sess-${++sessionSeq}`;
          activeSessions.add(sid);
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: sid } });
        });
      } else if (msg.method === "session/resume") {
        // 按真实 DSH dsh-acp:1188 拒绝已激活会话的 resume
        if (activeSessions.has(msg.params?.sessionId)) {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Invalid params: session is already active: ${msg.params.sessionId}` } });
        } else {
          activeSessions.add(msg.params.sessionId);
          send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: msg.params.sessionId } });
        }
      } else if (msg.method === "session/set_config_option") {
        if (failSetModelOn && msg.params?.configId === "model" && String(msg.params.value).includes(failSetModelOn)) {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Invalid params: unknown model option: ${msg.params.value}` } });
        } else {
          send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
        }
      } else if (msg.method === "dsh/session_rename") {
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, sessionId: msg.params.sessionId, title: msg.params.title } });
      } else if (msg.method === "session/close") {
        activeSessions.delete(msg.params?.sessionId);
        send({ jsonrpc: "2.0", id: msg.id, result: {} });
      } else if (msg.method === "dsh/session_status") {
        const sid = msg.params.sessionId;
        const st = statusBySession.get(sid) ?? {
          ownership: activeSessions.has(sid) ? "owned-by-connection" : "not-found",
          state: activeSessions.has(sid) ? "live" : "missing",
          running: true,
          userMessageCount: 1,
        };
        send({ jsonrpc: "2.0", id: msg.id, result: st });
      } else if (msg.method === "session/prompt") {
        void Promise.resolve(onPrompt?.(msg.params, send)).then(
          (res) => send({ jsonrpc: "2.0", id: msg.id, result: res ?? { stopReason: "end_turn" } }),
          (err) => send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(err?.message ?? err) } }),
        );
      }
    }
  });

  return { clientStream: client, serverStream: server, calls, send, activeSessions };
}

function createMcpClient(input, output) {
  const decoder = new StringDecoder("utf8");
  let buf = "";
  let id = 1;
  const pending = new Map();
  output.on("data", (chunk) => {
    buf += decoder.write(chunk);
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (Object.hasOwn(msg, "id") && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(msg.error);
        else p.resolve(msg.result);
      }
    }
  });
  return {
    request(method, params) {
      const reqId = id++;
      return new Promise((resolve, reject) => {
        pending.set(reqId, { resolve, reject });
        input.write(JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params }) + "\n");
      });
    },
  };
}

async function openAndConfirmSinglePackageTask(projectRoot, taskName, configSnapshot) {
  const call = (argv) => withTerminalConfig(configSnapshot, () => executeParsedCommand(parseCommand(argv, { allowGlobal: false }), { projectRoot }));
  const opened = await call(["open", "--name", taskName, "--objective", "测试 MCP 调度主链路", "--entry", "code-review", "--raw-requirement", "按确定范围处理 R.md", "--expert-review", "skip"]);
  assert.equal(opened.ok, true, JSON.stringify(opened));
  const planned = await call(["plan", "--task", taskName, "--path", "R.md", "--user-quote", "确认 R.md 范围与跳过 expert"]);
  assert.equal(planned.ok, true, JSON.stringify(planned));
  const firstPlan = await call(["dispatch-plan", "--task", taskName]);
  if (firstPlan.stop === "needs-brief") return;
  const intentCard = firstPlan.pendingDecisions?.[0] ?? firstPlan.card;
  assert.equal(intentCard?.kind, "intent", JSON.stringify(firstPlan));
  const acceptOpt = intentCard.choices.find((c) => /确认|同意|批准/.test(c.label));
  assert.ok(acceptOpt, JSON.stringify(intentCard.choices));
  const decided = await call(["decide", "--task", taskName, "--decision-id", intentCard.decisionId, "--choice", String(acceptOpt.n), "--user-quote", "同意进入代码审查波次"]);
  assert.equal(decided.ok, true, JSON.stringify(decided));
}

test("1. withTerminalConfig 并发隔离与原生权限隔离（nativeInvocation === false）", async () => {
  const cfgA = { entryId: "team-work-dsh", profile: "prof-a", tiers: { junior: { provider: "pa", model: "ma" }, senior: { provider: "pa", model: "ms" }, expert: { provider: "pa", model: "me" } } };
  const cfgB = { entryId: "team-work-dsh", profile: "prof-b", tiers: { junior: { provider: "pb", model: "mb" }, senior: { provider: "pb", model: "ms" }, expert: { provider: "pb", model: "me" } } };
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  try {
    const projectRoot = await makeProject({ workflow: FIX_WORKFLOW, policy: FIX_POLICY });
    const [resA, resB] = await Promise.all([
      withTerminalConfig(cfgA, async () => {
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(nativeInvocation(), false);
        return rawTw(["models"], { projectRoot });
      }),
      withTerminalConfig(cfgB, async () => {
        assert.equal(nativeInvocation(), false);
        return rawTw(["models"], { projectRoot });
      }),
    ]);
    assert.equal(resA.profile, "prof-a");
    assert.equal(resA.tiers.find((x) => x.tier === "junior")?.provider, "pa");
    assert.equal(resB.profile, "prof-b");
    assert.equal(resB.tiers.find((x) => x.tier === "junior")?.provider, "pb");
    await fsp.rm(projectRoot, { recursive: true, force: true });
  } finally {
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("2. PlatformRegistry 严格投影 3 键且禁取保留字 tier；tw 工具拦截非 help 派单", async () => {
  assert.throws(() => new PlatformRegistry({ defaultPlatform: "tier" }), /tier/);
  const reg = new PlatformRegistry({ defaultPlatform: "dsh" });
  assert.throws(() => reg.register({ id: "tier" }), /tier/);

  const projectRoot = await makeProject();
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  try {
    const mock = startMockDshSocketServer();
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    reg.register(runner);
    const rec = await reg.resolveConfigRecord("dsh");
    assert.equal(rec.platform, "dsh");
    assert.deepEqual(Object.keys(reg.toRuntimeConfigSnapshot(rec)).sort(), ["entryId", "profile", "tiers"]);

    const dispatcher = createDispatcher({ registry: reg });
    const blocked = await dispatcher.runTw({ args: ["dispatch-plan", "--task", "t1"], projectRoot });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "AUTH_ACTOR_INVALID");

    const helpOk = await dispatcher.runTw({ args: ["dispatch-plan", "--help"], projectRoot });
    assert.equal(helpOk.ok, true);
    runner.close();
    await fsp.rm(projectRoot, { recursive: true, force: true });
  } finally {
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("3. MCP 握手、端到端派发（configure_connection/set_config/rename/agent-map/prompt）、成员交付与整波结项", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-home-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");

  try {
    const settledEvents = [];
    const mock = startMockDshSocketServer({
      onPrompt: async (params, send) => {
        // 成员收到冻结正文后更新 R.md 并通过 tw deliver 交卷
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", title: "edit", rawInput: { path: "R.md" }, status: "ok" } },
        });
        await fsp.writeFile(path.join(projectRoot, "R.md"), "# 审阅完成\n");
        const keyMatch = params.prompt[0].text.match(/--key\s+(\S+)/)?.[1];
        const dispatchKey = keyMatch || "d1-46ff32";
        const rec = await withTerminalConfig(undefined, () => readTerminalDispatchRecord(projectRoot, "demo", dispatchKey));
        const deliv = await withTerminalConfig(undefined, () =>
          executeParsedCommand(parseCommand(["deliver", "--task", "demo", "--key", rec.key, "--outcome", "delivered", "--summary", "完成审阅报告", "--paths", "R.md"], { allowGlobal: false }), { projectRoot }),
        );
        assert.equal(deliv.ok, true, JSON.stringify(deliv));
        return { stopReason: "end_turn" };
      },
    });

    const logger = createMcpLogger({ logDir: path.join(tmpHome, "logs"), level: "debug" });
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({
      registry,
      logger,
      inflightIndexPath,
      notifier: { notify: async (ev) => settledEvents.push(ev) },
    });

    const c2s = new PassThrough();
    const s2c = new PassThrough();
    const mcpSrv = createMcpServer({ input: c2s, output: s2c, dispatcher, version: "1.1.7", logger });
    const mcpCli = createMcpClient(c2s, s2c);

    // MCP 握手与 tools/list
    const init = await mcpCli.request("initialize", { protocolVersion: "2024-11-05" });
    assert.equal(init.serverInfo.name, "team-work-runtime");
    assert.match(init.instructions, /tw-dispatch/);
    const listed = await mcpCli.request("tools/list", {});
    assert.deepEqual(listed.tools.map((t) => t.name), ["tw", "tw-dispatch", "tw-progress"]);

    // 准备任务到待填 brief 阶段
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));
    await openAndConfirmSinglePackageTask(projectRoot, "demo", snap);

    // 首次调 tw-dispatch 返回 needs-brief
    const needBrief = await mcpCli.request("tools/call", {
      name: "tw-dispatch",
      arguments: { task: "demo", projectRoot },
    });
    assert.equal(needBrief.structuredContent.stop, "needs-brief");
    const slotKey = needBrief.structuredContent.ready.slots[0].slot;

    // 传入 ready.ref 与 brief 启动成员
    const dispatched = await mcpCli.request("tools/call", {
      name: "tw-dispatch",
      arguments: {
        task: "demo",
        projectRoot,
        ready: needBrief.structuredContent.ready.ref,
        brief: { [slotKey]: "请完成 R.md 审阅并调 tw deliver 提交" },
        note: "代码审阅",
      },
    });
    const outCard = dispatched.structuredContent;
    assert.equal(outCard.ok, true, JSON.stringify(outCard));
    assert.equal(outCard.nextAction, "wait-children");
    assert.equal(outCard.dispatched[0].sessionId, "acp-sess-1");

    // 验证 DSH Socket 侧调用序列与零耦合屏蔽决策
    const methods = mock.calls.map((c) => c.method);
    assert.equal(methods[0], "dsh/configure_connection");
    assert.deepEqual(mock.calls[0].params.denyTools, ["tw", "tw-dispatch"]);
    assert.ok(methods.includes("session/new"));
    assert.deepEqual(mock.calls.find((c) => c.method === "session/new").params.mcpServers, []);
    assert.ok(methods.includes("session/set_config_option"));
    assert.ok(methods.includes("dsh/session_rename"));
    assert.match(mock.calls.find((c) => c.method === "dsh/session_rename").params.title, /^CR·owner.*代码审阅 #demo$/);

    // 等待整波结算回调与日志刷盘
    for (let i = 0; i < 30 && settledEvents.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(settledEvents.length, 1);
    assert.equal(settledEvents[0].event, "wave-settled");
    assert.equal(settledEvents[0].results[0].reported, true);

    // 验证外置对账索引已自动清理，且全局日志文件未写入业务工作区
    const remainingIdx = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(remainingIdx.length, 0);
    await logger.flush();
    assert.equal((await fsp.readdir(projectRoot)).includes("tw-mcp.jsonl"), false);

    await mcpSrv.close();
    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
    await fsp.rm(projectRoot, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("4. 严格模型报错红线：模型不可用立即 session/close，不写 agents.json 也不退回默认模型", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-failm-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");

  try {
    const mock = startMockDshSocketServer({ failSetModelOn: "mock-j" });
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({ registry, inflightIndexPath });

    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));
    await openAndConfirmSinglePackageTask(projectRoot, "badmodel", snap);
    const needBrief = await dispatcher.runDispatch({ task: "badmodel", projectRoot });
    const slotKey = needBrief.ready.slots[0].slot;

    const failed = await dispatcher.runDispatch({
      task: "badmodel",
      projectRoot,
      ready: needBrief.ready.ref,
      brief: { [slotKey]: "验证切模型失败不降级" },
    });

    assert.equal(failed.ok, false);
    assert.equal(failed.failures, 1);
    assert.equal(failed.nextAction, "recover");
    // 必须销毁空会话，且绝不发 session/prompt 与 agent-map
    assert.ok(mock.calls.some((c) => c.method === "session/close"));
    assert.equal(mock.calls.some((c) => c.method === "session/prompt"), false);

    const agentsJson = JSON.parse(await fsp.readFile(path.join(projectRoot, ".team-work/tasks/badmodel/agents.json"), "utf8"));
    assert.deepEqual(agentsJson.mappings ?? {}, {});
    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
    await fsp.rm(projectRoot, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("5. tw-progress turn 隔离、tool_call_update 保留工具名、turn 结束回退 inspectSession & active-in-host-ui 保护", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-prog-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");

  try {
    let releasePrompt;
    const statusBySession = new Map();
    const mock = startMockDshSocketServer({
      statusBySession,
      onPrompt: (params, send) =>
        new Promise((resolve) => {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "bash", rawInput: { CommandLine: "npm test" }, status: "running" } },
          });
          // 真实 DSH 的 tool_call_update 不再重复带 title 与 rawInput，客户端须按 toolCallId 还原
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed" } },
          });
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: params.sessionId, update: { sessionUpdate: "usage_update", contextTokens: 12345 } },
          });
          // 非活跃会话噪声不应污染当前槽
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: "untracked-ui-noise", update: { sessionUpdate: "tool_call", title: "noise", status: "ok" } },
          });
          releasePrompt = resolve;
        }),
    });

    let waveSettled = false;
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({
      registry,
      inflightIndexPath,
      notifier: { notify: async () => { waveSettled = true; } },
    });
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));

    await openAndConfirmSinglePackageTask(projectRoot, "prog", snap);
    const needBrief = await dispatcher.runDispatch({ task: "prog", projectRoot });
    const slotKey = needBrief.ready.slots[0].slot;
    await dispatcher.runDispatch({
      task: "prog",
      projectRoot,
      ready: needBrief.ready.ref,
      brief: { [slotKey]: "检查进展与 wait-inflight" },
    });

    // 等待流式 update 到达客户端
    await new Promise((r) => setTimeout(r, 30));
    const prog = await dispatcher.runProgress({ task: "prog", projectRoot });
    assert.equal(prog.ok, true);
    assert.equal(prog.members[0].runtimeState, "running");
    assert.equal(prog.members[0].contextTokens, 12345);
    assert.equal(prog.members[0].currentAction, "bash: npm test (completed)");

    // 模拟宿主 UI 打开了该会话，再次调 tw-dispatch 进入 wait-inflight 时必须保护拒调 resume 并返 recover
    statusBySession.set("acp-sess-1", { ownership: "active-in-host-ui", state: "live", running: false, userMessageCount: 1 });
    const waitCard = await dispatcher.runDispatch({ task: "prog", projectRoot });
    assert.equal(waitCard.stop, "wait-inflight");
    assert.equal(waitCard.nextAction, "recover");
    assert.equal(waitCard.dispatched[0].action, "active-in-host-ui");
    assert.equal(mock.calls.some((c) => c.method === "session/resume"), false);

    // turn 结束但尚未 tw deliver 交卷：runProgress 必须自动回退 inspectSession 读取真实 state/lastEventAt/lastToolName
    releasePrompt?.({ stopReason: "end_turn" });
    await new Promise((r) => setTimeout(r, 30));
    statusBySession.set("acp-sess-1", {
      ownership: "persisted-only",
      state: "persisted",
      running: false,
      lastEventAt: Date.now() - 5000,
      lastToolName: "bash",
      userMessageCount: 1,
    });
    const progAfterTurn = await dispatcher.runProgress({ task: "prog", projectRoot });
    assert.equal(progAfterTurn.members[0].runtimeState, "persisted");
    assert.equal(typeof progAfterTurn.members[0].idleSec, "number");

    assert.equal(buildDispatchLabel({ task: "prog", stage: "code-review" }, { role: "owner" }), "CR·owner · prog-owner-r1 #prog");
    for (let i = 0; i < 30 && !waveSettled; i++) await new Promise((r) => setTimeout(r, 15));
    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    await fsp.rm(projectRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("6. continuation 续派全分支：owned-by-connection 走 followup 禁 resume、running 拒绝、persisted-only 走 resume 失败回收、缺映射拒绝", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-cont-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");

  try {
    const statusBySession = new Map();
    const settledEvents = [];
    let forcePromptDeliver = "owner1";
    const mock = startMockDshSocketServer({
      statusBySession,
      onPrompt: async (params) => {
        if (forcePromptDeliver === "owner1") {
          await fsp.writeFile(path.join(projectRoot, "R.md"), "# r1\n");
          const key = params.prompt[0].text.match(/--key\s+(\S+)/)[1];
          await withTerminalConfig(undefined, () =>
            executeParsedCommand(parseCommand(["deliver", "--task", "cont", "--key", key, "--outcome", "delivered", "--summary", "r1", "--paths", "R.md"], { allowGlobal: false }), { projectRoot }),
          );
        }
        return { stopReason: "end_turn" };
      },
    });
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({ registry, inflightIndexPath, notifier: { notify: async (ev) => settledEvents.push(ev) } });
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));

    await openAndConfirmSinglePackageTask(projectRoot, "cont", snap);

    // 1. 第 1 轮 Owner 交付
    const nb1 = await dispatcher.runDispatch({ task: "cont", projectRoot });
    await dispatcher.runDispatch({ task: "cont", projectRoot, ready: nb1.ready.ref, brief: { [nb1.ready.slots[0].slot]: "r1" } });
    for (let i = 0; i < 30 && settledEvents.length < 1; i++) await new Promise((r) => setTimeout(r, 20));
    const ownerSessionId = settledEvents[0].results[0].sessionId;

    // 2. Challenger 打回 request-changes，触发第 2 轮 Owner continuation=true
    forcePromptDeliver = "challenger";
    const nbCh = await dispatcher.runDispatch({ task: "cont", projectRoot });
    await dispatcher.runDispatch({ task: "cont", projectRoot, ready: nbCh.ready.ref, brief: { [nbCh.ready.slots[0].slot]: "challenge r1" } });
    for (let i = 0; i < 30 && settledEvents.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    const chKey = settledEvents[1].results[0].key;
    const revRes = await withTerminalConfig(undefined, () =>
      executeParsedCommand(
        parseCommand([
          "review", "--task", "cont", "--key", chKey, "--recommendation", "rework",
          "--summary", "需修改 R.md", "--findings", JSON.stringify([{ severity: "risk", disposition: "must-fix", statement: "补注释", scope: { kind: "all-covered" } }]),
        ], { allowGlobal: false }),
        { projectRoot },
      ),
    );
    assert.equal(revRes.ok, true, JSON.stringify(revRes));

    // 获取第 2 轮 Owner 续派就绪
    const nb2 = await dispatcher.runDispatch({ task: "cont", projectRoot });
    assert.equal(nb2.stop, "needs-brief");
    const r2Slot = nb2.ready.slots[0].slot;

    // 2a. owned-by-connection 且 running: false：走 followup（直发 prompt 绝不发 session/resume，避免 -32602）
    forcePromptDeliver = "owner2";
    statusBySession.set(ownerSessionId, { ownership: "owned-by-connection", state: "live", running: false, userMessageCount: 1 });
    const callsBeforeFollowup = mock.calls.length;
    const followupOk = await dispatcher.runDispatch({
      task: "cont",
      projectRoot,
      ready: nb2.ready.ref,
      brief: { [r2Slot]: "respond r1" },
    });
    assert.equal(followupOk.ok, true, JSON.stringify(followupOk));
    assert.equal(followupOk.dispatched[0].action, "followup");
    assert.equal(followupOk.dispatched[0].sessionId, ownerSessionId);
    const followupCalls = mock.calls.slice(callsBeforeFollowup).map((c) => c.method);
    assert.equal(followupCalls.includes("session/resume"), false, "owned-by-connection 严禁发 session/resume");
    assert.ok(followupCalls.includes("session/prompt"));

    // 2b. 若处于 continuation 且原会话仍在 running，必须拒绝并发投递
    const taskRun = "contrun";
    await openAndConfirmSinglePackageTask(projectRoot, taskRun, snap);
    forcePromptDeliver = "owner_run";
    const nbR1 = await dispatcher.runDispatch({ task: taskRun, projectRoot });
    const dr1 = await dispatcher.runDispatch({ task: taskRun, projectRoot, ready: nbR1.ready.ref, brief: { [nbR1.ready.slots[0].slot]: "run1" } });
    const kR1 = dr1.dispatched[0].key;
    const sR1 = dr1.dispatched[0].sessionId;
    for (let i = 0; i < 30 && settledEvents.length < 4; i++) await new Promise((r) => setTimeout(r, 20));
    await fsp.writeFile(path.join(projectRoot, "R.md"), "# r1\n");
    await withTerminalConfig(undefined, () =>
      executeParsedCommand(parseCommand(["deliver", "--task", taskRun, "--key", kR1, "--outcome", "delivered", "--summary", "r1", "--paths", "R.md"], { allowGlobal: false }), { projectRoot }),
    );
    const nbChR = await dispatcher.runDispatch({ task: taskRun, projectRoot });
    forcePromptDeliver = "ch_run";
    const chResR = await dispatcher.runDispatch({ task: taskRun, projectRoot, ready: nbChR.ready.ref, brief: { [nbChR.ready.slots[0].slot]: "ch" } });
    for (let i = 0; i < 30 && settledEvents.length < 5; i++) await new Promise((r) => setTimeout(r, 20));
    await withTerminalConfig(undefined, () =>
      executeParsedCommand(
        parseCommand([
          "review", "--task", taskRun, "--key", chResR.dispatched[0].key, "--recommendation", "rework",
          "--summary", "r2", "--findings", JSON.stringify([{ severity: "risk", disposition: "must-fix", statement: "r2", scope: { kind: "all-covered" } }]),
        ], { allowGlobal: false }),
        { projectRoot },
      ),
    );
    const nbR2 = await dispatcher.runDispatch({ task: taskRun, projectRoot });
    statusBySession.set(sR1, { ownership: "owned-by-connection", state: "live", running: true, userMessageCount: 1 });
    const rejectRunning = await dispatcher.runDispatch({
      task: taskRun,
      projectRoot,
      ready: nbR2.ready.ref,
      brief: { [nbR2.ready.slots[0].slot]: "respond r1" },
    });
    assert.equal(rejectRunning.ok, false);
    assert.match(rejectRunning.dispatched[0].error, /仍在运行中/);

    // 3. persisted-only 走 resume 且 onSessionBound 失败时自动调 session/close 回收
    mock.activeSessions.delete(ownerSessionId);
    await assert.rejects(
      runner.launchOrResume({
        mode: "resume",
        cwd: projectRoot,
        sessionId: ownerSessionId,
        title: "恢复",
        prompt: "p",
        onSessionBound: async () => {
          throw new Error("boom agent-map");
        },
      }),
      /boom agent-map/,
    );
    assert.equal(mock.calls.at(-1).method, "session/close");
    assert.equal(mock.calls.at(-1).params.sessionId, ownerSessionId);

    // 4. 历史会话在宿主状态为 not-found 时 dispatcher 显式拒绝，绝不静默降级 session/new
    const task2 = "contmiss";
    await openAndConfirmSinglePackageTask(projectRoot, task2, snap);
    const call2 = (argv) => withTerminalConfig(snap, () => executeParsedCommand(parseCommand(argv, { allowGlobal: false }), { projectRoot }));
    const p1 = await call2(["dispatch-plan", "--task", task2]);
    const s1 = p1.ready.slots[0].slot;
    const p1d = await call2(["dispatch-plan", "--task", task2, "--ready", p1.ready.ref, "--brief", JSON.stringify({ [s1]: "first" })]);
    const k1 = p1d.waves[0].dispatchKey ?? p1d.waves[0].key;
    await call2(["agent-map", "--task", task2, "--key", k1, "--agent", "temp-agent-1"]);
    const d1Out = await call2(["deliver", "--task", task2, "--key", k1, "--outcome", "delivered", "--summary", "s1", "--paths", "R.md"]);
    assert.equal(d1Out.ok, true, JSON.stringify(d1Out));
    const pch = await call2(["dispatch-plan", "--task", task2]);
    const pchd = await call2(["dispatch-plan", "--task", task2, "--ready", pch.ready.ref, "--brief", JSON.stringify({ [pch.ready.slots[0].slot]: "rev" })]);
    const kCh = pchd.waves[0].dispatchKey ?? pchd.waves[0].key;
    await call2(["agent-map", "--task", task2, "--key", kCh, "--agent", "temp-agent-ch"]);
    const rChOut = await call2(["review", "--task", task2, "--key", kCh, "--recommendation", "rework", "--summary", "req", "--findings", JSON.stringify([{ severity: "risk", disposition: "must-fix", statement: "fix", scope: { kind: "all-covered" } }])]);
    assert.equal(rChOut.ok, true, JSON.stringify(rChOut));
    const callsBeforeMissing = mock.calls.length;
    const nbMiss = await dispatcher.runDispatch({ task: task2, projectRoot });
    const missRes = await dispatcher.runDispatch({ task: task2, projectRoot, ready: nbMiss.ready.ref, brief: { [nbMiss.ready.slots[0].slot]: "r2" } });
    assert.equal(missRes.ok, false);
    assert.match(missRes.dispatched[0].error, /禁止静默降级新建/);
    assert.equal(mock.calls.slice(callsBeforeMissing).some((c) => c.method === "session/new"), false);

    // 5. 角色模型变更导致 modelStaleForSession 时显式拒绝（不静默降级新建）
    const task3 = "contstale";
    await openAndConfirmSinglePackageTask(projectRoot, task3, snap);
    const q1 = await call2(["dispatch-plan", "--task", task3]);
    const q1d = await call2(["dispatch-plan", "--task", task3, "--ready", q1.ready.ref, "--brief", JSON.stringify({ [q1.ready.slots[0].slot]: "first" })]);
    const qk1 = q1d.waves[0].dispatchKey ?? q1d.waves[0].key;
    await call2(["agent-map", "--task", task3, "--key", qk1, "--agent", "stale-agent-1"]);
    await call2(["deliver", "--task", task3, "--key", qk1, "--outcome", "delivered", "--summary", "s1", "--paths", "R.md"]);
    const qch = await call2(["dispatch-plan", "--task", task3]);
    const qchd = await call2(["dispatch-plan", "--task", task3, "--ready", qch.ready.ref, "--brief", JSON.stringify({ [qch.ready.slots[0].slot]: "rev" })]);
    const qkCh = qchd.waves[0].dispatchKey ?? qchd.waves[0].key;
    await call2(["agent-map", "--task", task3, "--key", qkCh, "--agent", "stale-agent-ch"]);
    await call2(["review", "--task", task3, "--key", qkCh, "--recommendation", "rework", "--summary", "req", "--findings", JSON.stringify([{ severity: "risk", disposition: "must-fix", statement: "fix", scope: { kind: "all-covered" } }])]);
    const setRole = await call2(["roles", "--task", task3, "--set", "owner=mock-p/mock-s"]);
    assert.equal(setRole.ok, true, JSON.stringify(setRole));
    statusBySession.set("stale-agent-1", { ownership: "persisted-only", state: "persisted", running: false, userMessageCount: 1 });
    const callsBeforeStale = mock.calls.length;
    const nbStale = await dispatcher.runDispatch({ task: task3, projectRoot });
    // tw-dispatch 在 dispatch-plan 阶段或调度阶段均拒绝在未确认换模型时直接重建新会话
    assert.equal(nbStale.stop, "awaiting-user", JSON.stringify(nbStale));
    assert.equal(mock.calls.slice(callsBeforeStale).some((c) => c.method === "session/new"), false);

    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
    await fsp.rm(projectRoot, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("7. 多包并行 Latch 竞态（前包秒退不提前结算）& onSettled 未交付派单不误报 reported", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-latch-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");

  try {
    let newCount = 0;
    const settledEvents = [];
    const mock = startMockDshSocketServer({
      onSessionNew: async () => {
        newCount++;
        // 让第 2 个包创建稍慢，从而让第 1 个包在第 2 个包启动前就完成 prompt
        if (newCount === 2) await new Promise((r) => setTimeout(r, 40));
      },
      onPrompt: async (params) => {
        const key = params.prompt[0].text.match(/--key\s+(\S+)/)[1];
        if (params.sessionId === "acp-sess-1") {
          await fsp.writeFile(path.join(projectRoot, "A.md"), "a\n");
          await withTerminalConfig(undefined, () =>
            executeParsedCommand(parseCommand(["deliver", "--task", "latch", "--key", key, "--outcome", "delivered", "--summary", "a", "--paths", "A.md"], { allowGlobal: false }), { projectRoot }),
          );
          return { stopReason: "end_turn" };
        }
        // 包 B 故意不调 deliver（模拟未交付或被回收）
        await new Promise((r) => setTimeout(r, 30));
        return { stopReason: "end_turn" };
      },
    });
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({ registry, inflightIndexPath, notifier: { notify: async (ev) => settledEvents.push(ev) } });
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));

    const call = (argv) => withTerminalConfig(snap, () => executeParsedCommand(parseCommand(argv, { allowGlobal: false }), { projectRoot }));
    assert.equal((await call(["open", "--name", "latch", "--objective", "多包竞态", "--entry", "code-review", "--raw-requirement", "A 与 B", "--expert-review", "skip"])).ok, true);
    assert.equal((await call(["plan", "--task", "latch", "--packages", JSON.stringify([
      { id: "pa", writable: ["A.md:code-review"], done: ["done A"], dependsOn: [] },
      { id: "pb", writable: ["B.md:code-review"], done: ["done B"], dependsOn: [] },
    ]), "--user-quote", "确认两包"])).ok, true);
    const fp = await call(["dispatch-plan", "--task", "latch"]);
    if (fp.stop === "awaiting-user") {
      const card = fp.pendingDecisions?.[0] ?? fp.card;
      const acc = card.choices.find((c) => /确认|同意|批准/.test(c.label));
      await call(["decide", "--task", "latch", "--decision-id", card.decisionId, "--choice", String(acc.n), "--user-quote", "ok"]);
    }

    const nb = await dispatcher.runDispatch({ task: "latch", projectRoot });
    const briefs = Object.fromEntries(nb.ready.slots.map((s) => [s.slot, `do ${s.slot}`]));
    const res = await dispatcher.runDispatch({ task: "latch", projectRoot, ready: nb.ready.ref, brief: briefs });
    assert.equal(res.ok, true);
    assert.equal(res.dispatched.length, 2);

    for (let i = 0; i < 40 && settledEvents.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(settledEvents.length, 1);
    assert.equal(settledEvents[0].results.length, 2);
    const rA = settledEvents[0].results.find((r) => r.package === "pa");
    const rB = settledEvents[0].results.find((r) => r.package === "pb");
    assert.equal(rA.reported, true);
    assert.equal(rB.reported, false, "未调 deliver 的包不得误报 reported: true");
    assert.equal(dispatcher.activeWaveCount, 0);

    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
    await fsp.rm(projectRoot, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("8. tw plan 自动注入配置不报 unresolved & preflight 版本/权限严格校验", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const projectRoot = await makeProject();
  try {
    const mock = startMockDshSocketServer();
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({ registry });

    const op = await dispatcher.runTw({
      args: ["open", "--name", "plan-cfg", "--objective", "测试 plan 注入", "--entry", "code-review", "--raw-requirement", "R.md", "--expert-review", "skip"],
      projectRoot,
    });
    assert.equal(op.ok, true, JSON.stringify(op));
    const pl = await dispatcher.runTw({
      args: ["plan", "--task", "plan-cfg", "--path", "R.md", "--user-quote", "确认"],
      projectRoot,
    });
    assert.equal(pl.ok, true, JSON.stringify(pl));

    const binPath = path.resolve(process.cwd(), "bin/tw.mjs");
    const pkg = JSON.parse(await fsp.readFile(path.resolve(process.cwd(), "package.json"), "utf8"));
    const { stdout } = await execFileAsync(process.execPath, [binPath, "--version"]);
    assert.equal(stdout.trim(), pkg.version);

    assert.equal(await defaultCheckTwBinary({ projectRoot, expectedVersion: pkg.version, execFileFn: async () => ({ stdout: pkg.version + "\n" }) }), pkg.version);
    await assert.rejects(
      defaultCheckTwBinary({ projectRoot, expectedVersion: pkg.version, execFileFn: async () => ({ stdout: "0.0.1\n" }) }),
      /不一致/,
    );
    await assert.rejects(
      defaultCheckTwBinary({ projectRoot, expectedVersion: pkg.version, execFileFn: async () => { throw Object.assign(new Error("eacces"), { code: "EACCES" }); } }),
      /EACCES/,
    );
    await assert.rejects(
      defaultCheckTwBinary({ projectRoot, expectedVersion: pkg.version, execFileFn: async () => { throw Object.assign(new Error("exit 1"), { code: 1 }); } }),
      /校验失败/,
    );
    runner.close();
  } finally {
    await fsp.rm(projectRoot, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("9. mcp-inflight 并发写无丢失 & wait-inflight persisted-only prompt-missing-recover 对账", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-idx-"));
  const projectA = await makeProject();
  const projectB = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");

  try {
    const statusBySession = new Map();
    const promptResolvers = [];
    const mock = startMockDshSocketServer({
      statusBySession,
      onPrompt: () => new Promise((resolve) => {
        promptResolvers.push(resolve);
      }),
    });
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    let settledCnt = 0;
    const dispatcher = createDispatcher({
      registry,
      inflightIndexPath,
      notifier: { notify: async () => { settledCnt++; } },
    });
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));

    await openAndConfirmSinglePackageTask(projectA, "ta", snap);
    await openAndConfirmSinglePackageTask(projectB, "tb", snap);
    const nbA = await dispatcher.runDispatch({ task: "ta", projectRoot: projectA });
    const nbB = await dispatcher.runDispatch({ task: "tb", projectRoot: projectB });

    await Promise.all([
      dispatcher.runDispatch({ task: "ta", projectRoot: projectA, ready: nbA.ready.ref, brief: { [nbA.ready.slots[0].slot]: "a" } }),
      dispatcher.runDispatch({ task: "tb", projectRoot: projectB, ready: nbB.ready.ref, brief: { [nbB.ready.slots[0].slot]: "b" } }),
    ]);
    const saved = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(saved.length, 2, "并发写入 mcp-inflight.json 不得覆盖丢条目");

    const sidA = saved.find((r) => r.task === "ta").sessionId;
    statusBySession.set(sidA, { ownership: "persisted-only", state: "persisted", running: false, userMessageCount: 0 });
    const waitAudit = await dispatcher.runDispatch({ task: "ta", projectRoot: projectA });
    assert.equal(waitAudit.stop, "wait-inflight");
    assert.equal(waitAudit.dispatched[0].action, "prompt-missing-recover");

    for (const resolve of promptResolvers) resolve({ stopReason: "end_turn" });
    for (let i = 0; i < 30 && settledCnt < 2; i++) await new Promise((r) => setTimeout(r, 15));
    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    await fsp.rm(projectA, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    await fsp.rm(projectB, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("10. DshAcpPlatform 并发单飞 initialize 去重、配置失败关 Socket 不泄漏、断连重连再初始化", async () => {
  let connectCount = 0;
  let shouldFailCfg = true;
  let mock1;
  let mock2;
  const runner = new DshAcpPlatform({
    connectStream: async () => {
      connectCount++;
      if (connectCount === 1) {
        mock1 = startMockDshSocketServer({
          onConfigure: async () => {
            if (shouldFailCfg) throw new Error("cfg fail");
          },
        });
        return mock1.clientStream;
      }
      mock2 = startMockDshSocketServer();
      return mock2.clientStream;
    },
    checkTwBinary: async () => {},
  });

  await assert.rejects(runner.readPlatformTiers(), /cfg fail/);
  assert.equal(mock1.clientStream.destroyed, true);

  shouldFailCfg = false;
  await Promise.all([
    runner.launchOrResume({ mode: "new", cwd: "/tmp", modelRef: { provider: "mock-p", modelName: "mock-j" }, title: "t1", prompt: "p1" }),
    runner.launchOrResume({ mode: "new", cwd: "/tmp", modelRef: { provider: "mock-p", modelName: "mock-j" }, title: "t2", prompt: "p2" }),
  ]);
  assert.equal(mock2.calls.filter((c) => c.method === "initialize").length, 1);

  // 3. 断连后重连必须在新连接上重新 initialize
  const mock2b = startMockDshSocketServer();
  const mock3 = startMockDshSocketServer();
  let reconnSeq = 0;
  const runnerReconnect = new DshAcpPlatform({
    connectStream: async () => (++reconnSeq === 1 ? mock2b.clientStream : mock3.clientStream),
    checkTwBinary: async () => {},
  });
  await runnerReconnect.closeSession("s1");
  mock2b.serverStream.destroy();
  await new Promise((r) => setTimeout(r, 20));
  await runnerReconnect.closeSession("s2");
  assert.equal(mock3.calls.filter((c) => c.method === "initialize").length, 1);
  runner.close();
  runnerReconnect.close();
});

test("11. mcp/server 参数强校验（-32602 / additionalProperties）与并发请求非阻塞", async () => {
  let releaseSlow;
  const fakeDispatcher = {
    runTw: async () => ({ ok: true }),
    runDispatch: () => new Promise((resolve) => {
      releaseSlow = resolve;
    }),
    runProgress: async () => ({ ok: true }),
  };

  const c2s = new PassThrough();
  const s2c = new PassThrough();
  const mcpSrv = createMcpServer({ input: c2s, output: s2c, dispatcher: fakeDispatcher, version: "1.1.7" });
  const mcpCli = createMcpClient(c2s, s2c);

  await assert.rejects(
    mcpCli.request("tools/call", { name: "no_such_tool", arguments: {} }),
    (err) => err.code === -32602,
  );
  await assert.rejects(
    mcpCli.request("tools/call", { name: "tw-dispatch", arguments: { task: "t", projectRoot: "/tmp", briefs: {} } }),
    (err) => err.code === -32602 && err.message.includes("briefs"),
  );
  await assert.rejects(
    mcpCli.request("tools/call", { name: "tw-dispatch", arguments: { task: "t", projectRoot: "/tmp", brief: { s1: 123 } } }),
    (err) => err.code === -32602,
  );

  const slowPromise = mcpCli.request("tools/call", { name: "tw-dispatch", arguments: { task: "t", projectRoot: "/tmp" } });
  const pingRes = await Promise.race([
    mcpCli.request("ping", {}),
    new Promise((_, rej) => setTimeout(() => rej(new Error("ping 被阻塞超时")), 300)),
  ]);
  assert.deepEqual(pingRes, {});
  releaseSlow?.({ ok: true });
  const slowOut = await slowPromise;
  assert.equal(slowOut.structuredContent.ok, true);

  await mcpSrv.close();

  // 5. 超长帧拒收返回 -32600 且 close() 不自死锁
  const c2sOver = new PassThrough();
  const s2cOver = new PassThrough();
  const srvOver = createMcpServer({ input: c2sOver, output: s2cOver, dispatcher: fakeDispatcher, version: "1.1.7", maxFrameBytes: 128 });
  const errFramePromise = new Promise((resolve) => {
    const dec = new StringDecoder("utf8");
    let raw = "";
    s2cOver.on("data", (ch) => {
      raw += dec.write(ch);
      if (raw.includes("\n")) resolve(JSON.parse(raw.split("\n")[0]));
    });
  });
  c2sOver.write("x".repeat(200) + "\n");
  const errFrame = await errFramePromise;
  assert.equal(errFrame.error?.code, -32600);
  await Promise.race([
    srvOver.close(),
    new Promise((_, rej) => setTimeout(() => rej(new Error("超长帧 close 自死锁")), 300)),
  ]);

  // 6. 工具执行阶段业务错误（无 JSON-RPC .code）返回 isError: true 可读结果而非 -32603
  const errDispatcher = {
    runTw: async () => ({ ok: true }),
    runDispatch: async () => { throw new Error("找不到 `tw` 可执行命令"); },
    runProgress: async () => ({ ok: true }),
  };
  const c2sErr = new PassThrough();
  const s2cErr = new PassThrough();
  const srvErr = createMcpServer({ input: c2sErr, output: s2cErr, dispatcher: errDispatcher, version: "1.1.7" });
  const cliErr = createMcpClient(c2sErr, s2cErr);
  const bizErrOut = await cliErr.request("tools/call", { name: "tw-dispatch", arguments: { task: "t", projectRoot: "/tmp" } });
  assert.equal(bizErrOut.isError, true);
  assert.match(bizErrOut.structuredContent.message, /找不到 `tw`/);
  await srvErr.close();
});

test("12. NEEDS_CONFIG_COMMANDS 包含 decide：package-edit 确认决定卡自动注入配置快照不报 unresolved", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const projectRoot = await makeProject();
  try {
    const mock = startMockDshSocketServer();
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({ registry });

    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));
    await openAndConfirmSinglePackageTask(projectRoot, "dec-cfg", snap);
    // 已签合同后通过 plan 修改包写界触发待决确认卡，并用无 env 的 dispatcher.runTw(["decide", ...]) 确认（自动注入配置）
    const editPlan = await dispatcher.runTw({
      args: ["plan", "--task", "dec-cfg", "--packages", JSON.stringify([{ id: "pa", writable: ["R2.md:code-review"], done: ["done"], dependsOn: [] }])],
      projectRoot,
    });
    assert.equal(editPlan.ok, true, JSON.stringify(editPlan));
    const statusOrPlan = await dispatcher.runTw({
      args: ["status", "--task", "dec-cfg"],
      projectRoot,
    });
    const pendingCard = statusOrPlan.pendingDecisions?.[0];
    if (pendingCard) {
      const acc = pendingCard.choices.find((c) => /确认|同意|批准/.test(c.label));
      const decOut = await dispatcher.runTw({
        args: ["decide", "--task", "dec-cfg", "--decision-id", pendingCard.decisionId, "--choice", String(acc.n)],
        projectRoot,
      });
      assert.equal(decOut.ok, true, JSON.stringify(decOut));
    }
    runner.close();
  } finally {
    await fsp.rm(projectRoot, { recursive: true, force: true });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});
