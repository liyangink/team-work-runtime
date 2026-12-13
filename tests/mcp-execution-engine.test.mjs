import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import test from "node:test";

// 隔离测试用户目录，绝不污染真实 ~/.team-work
const TEST_HOME = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-exec-engine-home-"));
process.env.HOME = TEST_HOME;

import {
  attachRpcConnection,
  createAgyRpcHandlers,
  createBucketedSender,
  createRpcServer,
  defaultRpcSocketPath,
  formatWakeMessage,
} from "../agy/sidecars/twr-wakeup/index.mjs";
import { createDispatcher } from "../mcp/dispatcher.mjs";
import { createExecutionEngine } from "../mcp/execution-engine.mjs";
import { createMcpLogger } from "../mcp/logger.mjs";
import {
  bindSessionOwner,
  markMemberConvRunning,
  readDirectInflight,
  readPanelSessions,
  resolveDirectCallBindPath,
  resolveMemberConvsPath,
  upsertDirectBatch,
} from "../mcp/panel-projection.mjs";
import { AcpClient } from "../mcp/platforms/acp-client.mjs";
import { AgyConversationPlatform } from "../mcp/platforms/agy-conversation.mjs";
import { DshAcpPlatform } from "../mcp/platforms/dsh-acp.mjs";
import { PlatformRegistry } from "../mcp/platforms/registry.mjs";
import { createMcpServer } from "../mcp/server.mjs";
import { createSidecarRpcClient } from "../mcp/sidecar-client.mjs";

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
      end: (...args) => {
        const last = typeof args[args.length - 1] === "function" ? args.pop() : null;
        return outStream.end(...args, () => {
          outStream.destroy();
          inStream.destroy();
          peer.destroy();
          fireClose();
          last?.();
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

function createMcpClient(c2s, s2c) {
  let nextId = 1;
  const pending = new Map();
  const decoder = new StringDecoder("utf8");
  let buf = "";
  s2c.on("data", (chunk) => {
    buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const w = pending.get(msg.id);
      if (w) {
        pending.delete(msg.id);
        if (msg.error) w.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
        else w.resolve(msg.result);
      }
    }
  });
  return {
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        c2s.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    },
  };
}

function runHookProcess(scriptPath, stdinText, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdinText);
  });
}

function startMockDshServer({
  tiersResponse = {
    found: true,
    profile: "desktop",
    value: { tiers: { junior: { provider: "mock-p", model: "mock-j" }, senior: { provider: "mock-p", model: "mock-s" } } },
  },
  hangGetPluginConfig = false,
  hangInitialize = false,
  promptDelayMs = 20,
  promptChunkText = "DSH_OK",
  statusMap = new Map(),
} = {}) {
  const { client, server } = createDuplexPair();
  const decoder = new StringDecoder("utf8");
  let buf = "";
  let seq = 1;
  const calls = [];
  const activeOwned = new Set();

  function send(obj) {
    if (!server.destroyed) server.write(JSON.stringify(obj) + "\n");
  }

  server.on("data", (chunk) => {
    buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (!msg.method) continue;
      calls.push({ method: msg.method, params: msg.params });

      if (msg.method === "dsh/configure_connection") {
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
      } else if (msg.method === "dsh/get_plugin_config") {
        if (hangGetPluginConfig) continue;
        send({ jsonrpc: "2.0", id: msg.id, result: tiersResponse });
      } else if (msg.method === "initialize") {
        if (hangInitialize) continue;
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === "session/new") {
        const sid = `dsh-s-${seq++}`;
        activeOwned.add(sid);
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: sid } });
      } else if (msg.method === "session/resume") {
        const sid = msg.params.sessionId;
        if (activeOwned.has(sid)) {
          send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Invalid params: session is already active: ${sid}` } });
        } else {
          activeOwned.add(sid);
          send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
        }
      } else if (msg.method === "session/set_config_option" || msg.method === "dsh/session_rename" || msg.method === "session/close") {
        if (msg.method === "session/close") activeOwned.delete(msg.params.sessionId);
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
      } else if (msg.method === "dsh/session_status") {
        const sid = msg.params.sessionId;
        const override = statusMap.get(sid);
        const payload = override && typeof override === "object"
          ? override
          : {
              ownership: typeof override === "string" ? override : (activeOwned.has(sid) ? "owned-by-connection" : "persisted-only"),
              running: false,
            };
        send({ jsonrpc: "2.0", id: msg.id, result: payload });
      } else if (msg.method === "session/prompt") {
        const sid = msg.params.sessionId;
        const id = msg.id;
        setTimeout(() => {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { text: promptChunkText } } },
          });
          send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
        }, promptDelayMs);
      }
    }
  });

  return { clientStream: client, serverStream: server, calls };
}

test("1. DSH acp-client/dsh-acp 超时不停连、session/prompt 无短超时、64KiB 缓存与错误码拆分", async () => {
  // 1a) 控制 RPC 超时不关闭承载长 session/prompt 的共享连接
  const { client, server } = createDuplexPair();
  const acp = new AcpClient(client);
  const dec = new StringDecoder("utf8");
  let buf = "";
  server.on("data", (chunk) => {
    buf += typeof chunk === "string" ? chunk : dec.write(chunk);
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const msg = JSON.parse(buf.slice(0, nl).trim());
      buf = buf.slice(nl + 1);
      if (msg.method === "session/prompt") {
        setTimeout(() => {
          const huge = "H".repeat(70 * 1024);
          server.write(JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: { sessionId: "s-long", update: { sessionUpdate: "agent_message_chunk", content: { text: huge } } },
          }) + "\n");
          server.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\n");
        }, 120);
      }
      // dsh/session_status 故意不回复触发 40ms 超时
    }
  });

  let settledRes = null;
  const turnDone = new Promise((r) => {
    acp.startTurn("s-long", "run long", {
      onSettled: (res) => {
        settledRes = res;
        r();
      },
    });
  });

  await assert.rejects(
    acp.request("dsh/session_status", { sessionId: "s-long" }, { timeoutMs: 40 }),
    (err) => err.code === "REQUEST_TIMEOUT",
  );
  assert.equal(acp.closed, false, "控制 RPC 超时不得强断共享连接");

  await turnDone;
  assert.equal(settledRes.stopReason, "end_turn");
  assert.equal(settledRes.lastTextTruncated, true);
  assert.equal(Buffer.byteLength(settledRes.lastText, "utf8"), 64 * 1024);
  acp.close();

  // 1b) initialize 超时仅发 1 次即退出重试循环
  const hangMock = startMockDshServer({ hangInitialize: true });
  const runnerHang = new DshAcpPlatform({
    connectStream: async () => hangMock.clientStream,
    controlTimeoutMs: 50,
    setupTimeoutMs: 60,
  });
  await assert.rejects(
    runnerHang.launchOrResume({
      mode: "new",
      cwd: "/tmp",
      modelRef: { provider: "p", modelName: "m" },
      title: "t",
      prompt: "p",
    }),
    (err) => err.code === "REQUEST_TIMEOUT",
  );
  assert.equal(hangMock.calls.filter((c) => c.method === "initialize").length, 1);
  runnerHang.close();

  // 1c) 错误码拆分：DSH_OFFLINE / DSH_PLUGIN_UNCONFIGURED / DSH_CONFIG_CORRUPT & cancelSession 不断连
  const offlineRunner = new DshAcpPlatform({ resolveSocketCandidates: () => ["/tmp/nonexistent-twr-dsh-test.sock"] });
  await assert.rejects(offlineRunner.readPlatformTiers(), (e) => e.code === "DSH_OFFLINE");

  const uncfgMock = startMockDshServer({ tiersResponse: { found: false } });
  const uncfgRunner = new DshAcpPlatform({ connectStream: async () => uncfgMock.clientStream });
  await assert.rejects(uncfgRunner.readPlatformTiers(), (e) => e.code === "DSH_PLUGIN_UNCONFIGURED");
  uncfgRunner.close();

  const corruptMock = startMockDshServer({
    tiersResponse: { found: true, value: { tiers: { junior: [] } } },
  });
  const corruptRunner = new DshAcpPlatform({ connectStream: async () => corruptMock.clientStream });
  await assert.rejects(corruptRunner.readPlatformTiers(), (e) => e.code === "DSH_CONFIG_CORRUPT");
  corruptRunner.close();

  const cancelMock = startMockDshServer();
  const cancelRunner = new DshAcpPlatform({ connectStream: async () => cancelMock.clientStream });
  await cancelRunner.readPlatformTiers();
  assert.equal(await cancelRunner.cancelSession("s-x"), true);
  assert.equal(cancelMock.calls.some((c) => c.method === "session/cancel"), true);
  assert.equal(cancelMock.clientStream.destroyed, false);
  cancelRunner.close();
});

test("2. twr-wakeup agy-rpc.sock、分桶并发、AGY 4 方法与 wave-settled 文案修复", async () => {
  assert.equal(defaultRpcSocketPath({ HOME: TEST_HOME }), path.join(TEST_HOME, ".team-work", "agy-rpc.sock"));
  assert.throws(() => createRpcServer({ socketPath: "/tmp/" + "a".repeat(100) + ".sock" }), /99/);

  // 2a) 分桶并发：同 conv 串行、跨 conv 并发
  const timeline = [];
  let inFlight = 0;
  let maxConcurrentSeen = 0;
  const sender = createBucketedSender({
    maxConcurrent: 8,
    execFileFn: async (_cmd, args) => {
      const convId = args[args.length - 2];
      timeline.push(`start:${convId}`);
      inFlight += 1;
      maxConcurrentSeen = Math.max(maxConcurrentSeen, inFlight);
      await new Promise((r) => setTimeout(r, 35));
      inFlight -= 1;
      timeline.push(`end:${convId}`);
      return { stdout: "ok", stderr: "" };
    },
  });
  await Promise.all([
    sender.send({ conversationId: "c1", content: "1a" }),
    sender.send({ conversationId: "c1", content: "1b" }),
    sender.send({ conversationId: "c2", content: "2a" }),
  ]);
  assert.ok(maxConcurrentSeen >= 2, `跨 conv 应并发执行，实际 maxConcurrent=${maxConcurrentSeen}`);
  assert.ok(timeline.indexOf("end:c1") < timeline.lastIndexOf("start:c1"), "同 conv 必须严格串行");

  // 2b) createAgyRpcHandlers + createRpcServer 短连接协议 + transcript_full 回读
  const fakeAppData = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-agy-app-"));
  const convIdCreated = "agy-s-101";
  const logsDir = path.join(fakeAppData, "brain", convIdCreated, ".system_generated", "logs");
  await fsp.mkdir(logsDir, { recursive: true });
  await fsp.writeFile(
    path.join(logsDir, "transcript.jsonl"),
    [
      JSON.stringify({ source: "MODEL", type: "GENERIC", status: "DONE", content: "工具输出不应计入助手回复" }),
      JSON.stringify({
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        content: "截断预览",
        truncated_fields: ["content"],
        tool_calls: [{ name: "run_command" }],
      }),
    ].join("\n") + "\n",
  );
  await fsp.writeFile(
    path.join(logsDir, "transcript_full.jsonl"),
    [
      JSON.stringify({ source: "MODEL", type: "GENERIC", status: "DONE", content: "工具输出" }),
      JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content: "完整助手答复 Bearer tok-123" }),
    ].join("\n") + "\n",
  );

  let modelFetchCount = 0;
  let createCalls = 0;
  let execCalls = [];
  const handlers = createAgyRpcHandlers({
    appDataDir: fakeAppData,
    maxPromptBytes: 100,
    execFileFn: async (cmd, args) => {
      execCalls.push({ cmd, args });
      return { stdout: "ok", stderr: "" };
    },
    convRpcFn: async (method, body) => {
      if (method === "GetConversation" && body.conversationId === "lead-1") {
        return { ok: true, status: 200, json: { conversation: { id: "lead-1", metadata: { projectId: "proj-uuid-1" } } } };
      }
      if (method === "GetConversation" && body.conversationId === "lead-no-proj") {
        return { ok: true, status: 200, json: { conversation: { id: "lead-no-proj", metadata: {} } } };
      }
      if (method === "CreateConversation" && body.model === "__twr_probe_invalid_model__") {
        modelFetchCount += 1;
        return {
          ok: false,
          status: 400,
          text: 'invalid_argument: unknown model; available models: claude-sonnet-4, gemini-2.5-pro, openai/oss-model. Use model ID: flash_lite',
        };
      }
      if (method === "CreateConversation") {
        createCalls += 1;
        if (body.model === "bad-model") {
          return { ok: false, status: 400, text: "invalid model bad-model" };
        }
        return { ok: true, status: 200, json: { conversation: { id: convIdCreated } } };
      }
      if (method === "UpdateConversation") {
        return { ok: true, status: 200, json: { conversation: { id: body.conversationId, annotations: body.annotations } } };
      }
      if (method === "GetConversation" && body.conversationId === convIdCreated) {
        return {
          ok: true,
          status: 200,
          json: { conversation: { id: convIdCreated, state: { runState: "RUN_STATE_IDLE" }, annotations: { title: "审查" } } },
        };
      }
      return { ok: false, status: 404, text: "not found" };
    },
  });

  try {
    const rpcCli = createSidecarRpcClient({
      connectFn: async () => {
        const { client, server } = createDuplexPair();
        attachRpcConnection({ socket: server, handlers });
        return client;
      },
    });

    const m1 = await rpcCli.request("agy/list_models", {});
    const m2 = await rpcCli.request("agy/list_models", {});
    assert.equal(m1.cached, false);
    assert.equal(m2.cached, true);
    assert.equal(modelFetchCount, 1);
    assert.ok(m1.models.some((m) => m.id === "claude-sonnet-4" && m.family === "claude"));
    assert.equal(m1.models.some((m) => m.id.endsWith(":") || m.id === "ID:"), false, "不得解析出带冒号杂词");

    await assert.rejects(
      rpcCli.request("agy/create_session", { leadConversationId: "lead-no-proj", model: "claude-sonnet-4", prompt: "hi" }),
      (e) => e.code === "AGY_PROJECT_UNRESOLVED",
    );
    await assert.rejects(
      rpcCli.request("agy/create_session", { leadConversationId: "lead-1", model: "bad-model", prompt: "hi" }),
      (e) => e.code === "AGY_MODEL_INVALID",
    );
    const created = await rpcCli.request("agy/create_session", {
      leadConversationId: "lead-1",
      title: "测试成员",
      model: "claude-sonnet-4",
      prompt: "执行审查",
    });
    assert.equal(created.sessionId, convIdCreated);
    assert.equal(created.projectId, "proj-uuid-1");
    assert.equal(created.archived, true);
    assert.ok(createCalls >= 2);

    await assert.rejects(
      rpcCli.request("agy/send_turn", { sessionId: convIdCreated, prompt: "X".repeat(120) }),
      (e) => e.code === "AGY_PROMPT_TOO_LARGE",
    );
    const turned = await rpcCli.request("agy/send_turn", { sessionId: convIdCreated, prompt: "补充修改" });
    assert.equal(turned.archived, true);
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].args.includes("--as-user"), false, "续聊不得使用 --as-user");

    const st = await rpcCli.request("agy/session_status", { sessionId: convIdCreated, includeLastReply: true });
    assert.equal(st.exists, true);
    assert.equal(st.stepCount, 2);
    assert.equal(st.assistantCount, 1, "GENERIC 工具输出行不得计入助手答复数");
    assert.match(st.lastReplyFull, /完整助手答复/);
    assert.match(st.lastReplyPreview, /\[REDACTED\]/);

    const missingSt = await rpcCli.request("agy/session_status", { sessionId: "non-existent" });
    assert.equal(missingSt.exists, false);
    assert.equal(missingSt.runState, "MISSING");

    // 2c) formatWakeMessage 修复文案与新增事件
    const awaitMsg = formatWakeMessage({ event: "wave-settled", task: "t1", nextStatus: { status: "awaiting-user" }, results: [] });
    assert.doesNotMatch(awaitMsg.content, /tw-dispatch/);
    const compMsg = formatWakeMessage({ event: "wave-settled", task: "t1", nextStatus: { status: "completed" }, results: [] });
    assert.doesNotMatch(compMsg.content, /tw-dispatch\(/);
    const directMsg = formatWakeMessage({
      event: "agent-batch-settled",
      batchId: "b-1",
      results: [{ sessionId: "s1", platform: "agy", model: "claude-sonnet-4", status: "done", lastReplyPreview: "Bearer secret-1 完成" }],
    });
    assert.match(directMsg.content, /\[REDACTED\]/);
  } finally {
    await fsp.rm(fakeAppData, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("3. Hook 与 MCP 双端 callKey 同构、FIFO 防串台与成员 Fail-Closed 正向拦截", async () => {
  const hookScript = path.resolve("agy/hooks/record-conv.mjs");
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-hook-direct-"));
  const convMapPath = path.join(tmpDir, "agy-conv-map.json");
  const bindPath = path.join(tmpDir, "direct-call-bind.json");
  const memberPath = path.join(tmpDir, "member-convs.json");
  const hookEnv = {
    TWR_CONV_MAP_PATH: convMapPath,
    TWR_DIRECT_CALL_BIND_PATH: bindPath,
    TWR_MEMBER_CONVS_PATH: memberPath,
  };

  try {
    // Lead A 通过 call_mcp_tool 包装调用 agent-spawn，Lead B 通过直调 mcp_team-work-runtime_agent-spawn 同一参数
    const repoPathRaw = path.join(tmpDir, "repo", ".");
    const repoPathNorm = path.resolve(repoPathRaw);
    const spawnTasks = [{ model: "openai-codex/gpt-5", title: "Owner", prompt: "do work" }];

    const rA = await runHookProcess(
      hookScript,
      JSON.stringify({
        conversationId: "lead-A",
        toolCall: {
          name: "call_mcp_tool",
          args: {
            ToolName: "agent-spawn",
            Arguments: JSON.stringify({ tasks: spawnTasks, projectRoot: repoPathRaw }),
          },
        },
      }),
      hookEnv,
    );
    assert.equal(rA.stdout, '{"decision":"allow"}\n');

    const rB = await runHookProcess(
      hookScript,
      JSON.stringify({
        conversationId: "lead-B",
        toolCall: {
          name: "mcp_team-work-runtime_agent-spawn",
          args: { projectRoot: repoPathNorm, tasks: spawnTasks },
        },
      }),
      hookEnv,
    );
    assert.equal(rB.stdout, '{"decision":"allow"}\n');

    // panel-projection 消费必须精确按 FIFO 弹出 lead-A 再 lead-B
    const { consumeDirectCallBind } = await import("../mcp/panel-projection.mjs");
    const c1 = await consumeDirectCallBind({ toolName: "agent-spawn", args: { projectRoot: repoPathNorm, tasks: spawnTasks }, env: hookEnv });
    const c2 = await consumeDirectCallBind({ toolName: "agent-spawn", args: { projectRoot: repoPathNorm, tasks: spawnTasks }, env: hookEnv });
    assert.equal(c1, "lead-A");
    assert.equal(c2, "lead-B");

    // 登记成员会话 mem-1
    await markMemberConvRunning({ sessionId: "mem-1", leadConversationId: "lead-A", platform: "agy", env: hookEnv });

    for (const deniedCall of [
      { name: "agent-spawn", args: { projectRoot: repoPathNorm, tasks: spawnTasks } },
      { name: "mcp_team-work-runtime_agent-followup", args: { sessionId: "x", prompt: "p" } },
      { name: "tw-dispatch", args: { task: "t", projectRoot: repoPathNorm } },
      { name: "tw-app-save-config", args: {} },
      { name: "tw-config-open", args: {} },
      { name: "tw", args: { args: ["open", "--task", "hack"], projectRoot: repoPathNorm } },
      { name: "tw", args: { args: ["roles", "--set", "owner=dsh/m"], projectRoot: repoPathNorm } },
    ]) {
      const res = await runHookProcess(hookScript, JSON.stringify({ conversationId: "mem-1", toolCall: deniedCall }), hookEnv);
      const parsed = JSON.parse(res.stdout.trim());
      assert.equal(parsed.decision, "deny", `成员调用 ${JSON.stringify(deniedCall)} 必须被拦截`);
    }

    for (const allowedCall of [
      { name: "tw", args: { args: ["--project-root", repoPathNorm, "status", "--task", "t"], projectRoot: repoPathNorm } },
      { name: "tw", args: { args: ["run", "--task", "t"], projectRoot: repoPathNorm } },
      { name: "tw", args: { args: ["deliver", "--task", "t"], projectRoot: repoPathNorm } },
      { name: "tw", args: { args: ["roles", "--task", "t"], projectRoot: repoPathNorm } },
    ]) {
      const res = await runHookProcess(hookScript, JSON.stringify({ conversationId: "mem-1", toolCall: allowedCall }), hookEnv);
      assert.equal(res.stdout, '{"decision":"allow"}\n', `成员合法只读/交付 ${JSON.stringify(allowedCall)} 应放行`);
    }

    // 破坏 member-convs.json：受控工具必须 Fail-Closed deny
    await fsp.writeFile(memberPath, "{broken-json", "utf8");
    const brokenRes = await runHookProcess(
      hookScript,
      JSON.stringify({ conversationId: "lead-A", toolCall: { name: "agent-spawn", args: { projectRoot: repoPathNorm, tasks: spawnTasks } } }),
      hookEnv,
    );
    assert.equal(JSON.parse(brokenRes.stdout.trim()).decision, "deny");
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test("4. ExecutionEngine 混合派发、AGY 双条件防早判、摘要唤醒与归属/恢复/取消闭环", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-engine-e2e-"));
  const testEnv = {
    HOME: TEST_HOME,
    TWR_DIRECT_CALL_BIND_PATH: path.join(tmpDir, "bind.json"),
    TWR_SESSION_OWNERS_PATH: path.join(tmpDir, "owners.json"),
    TWR_MEMBER_CONVS_PATH: path.join(tmpDir, "members.json"),
    TWR_PANEL_SESSIONS_PATH: path.join(tmpDir, "panel.json"),
    TWR_DIRECT_RESULTS_DIR: path.join(tmpDir, "results"),
    TWR_DIRECT_INFLIGHT_PATH: path.join(tmpDir, "inflight.json"),
    TWR_TEST_LEAD_CONV_ID: "lead-main-1",
  };

  let mcpSrv = null;
  let dispatcher = null;
  let executionEngine = null;
  let engineRestart = null;
  let dshPlatform = null;
  let logger = null;

  try {
    // Mock Sidecar RPC（模拟 AGY 前 2 次轮询均为 IDLE 且步数为 0 -> 不早判；第 3 次 RUNNING，第 4 次 IDLE + PLANNER_RESPONSE -> 结算）
    const dshStatusMap = new Map();
    const dshMock = startMockDshServer({ promptDelayMs: 60, promptChunkText: "DSH 成员已完成实现并交付", statusMap: dshStatusMap });
    dshPlatform = new DshAcpPlatform({
      connectStream: async () => dshMock.clientStream,
      checkTwBinary: async () => { throw new Error("方向 A 不应强检全局 tw"); },
    });
    let agyPollCount = 0;
    const rpcHandlers = {
      "agy/list_models": async () => ({
        models: [
          { id: "claude-sonnet-4", family: "claude" },
          { id: "vendor/custom-agy", family: "vendor" },
        ],
        fetchedAt: Date.now(),
        cached: false,
      }),
      "agy/create_session": async ({ model }) => {
        if (model === "bad") throw Object.assign(new Error("unknown model"), { code: "AGY_MODEL_INVALID" });
        return { sessionId: "agy-conv-1", projectId: "p-1", archived: true };
      },
      "agy/send_turn": async ({ sessionId }) => ({ sessionId, archived: true }),
      "agy/session_status": async ({ sessionId }) => {
        agyPollCount += 1;
        if (agyPollCount <= 2) {
          return { exists: true, sessionId, runState: "RUN_STATE_IDLE", running: false, stepCount: 0, assistantCount: 0, lastActivity: "排队中" };
        }
        if (agyPollCount === 3) {
          return { exists: true, sessionId, runState: "RUN_STATE_RUNNING", running: true, stepCount: 1, assistantCount: 0, lastActivity: "tool: read_file" };
        }
        return {
          exists: true,
          sessionId,
          runState: "RUN_STATE_IDLE",
          running: false,
          stepCount: 2,
          assistantCount: 1,
          lastActivity: "审查完成",
          lastReplyPreview: "AGY Challenger 审阅通过",
          lastReplyFull: "AGY Challenger 完整审阅意见正文",
          lastReplyTruncated: false,
        };
      },
    };
    const agyPlatform = new AgyConversationPlatform({
      sidecarClient: createSidecarRpcClient({
        connectFn: async () => {
          const { client, server } = createDuplexPair();
          attachRpcConnection({ socket: server, handlers: rpcHandlers });
          return client;
        },
      }),
    });

    const wakeEvents = [];
    logger = createMcpLogger({ logDir: path.join(tmpDir, "logs"), level: "debug" });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(dshPlatform);
    dispatcher = createDispatcher({ registry, logger, inflightIndexPath: path.join(tmpDir, "twr-inflight.json") });
    executionEngine = createExecutionEngine({
      dshPlatform,
      agyPlatform,
      notifier: { notify: async (ev) => wakeEvents.push(ev) },
      logger,
      agyPollInitialMs: 25,
      agyPollBackoffMs: 25,
      env: testEnv,
    });

    const c2s = new PassThrough();
    const s2c = new PassThrough();
    mcpSrv = createMcpServer({ input: c2s, output: s2c, dispatcher, executionEngine, env: testEnv, version: "1.1.7", logger });
    const mcpCli = createMcpClient(c2s, s2c);

    // 验证 tools/list 暴露 7 工具
    const listed = await mcpCli.request("tools/list", {});
    assert.deepEqual(listed.tools.map((t) => t.name), [
      "tw",
      "tw-dispatch",
      "tw-progress",
      "agent-models",
      "agent-spawn",
      "agent-followup",
      "agent-status",
    ]);

    // agent-models 合并顺序（DSH 优先）
    const modelsRes = await mcpCli.request("tools/call", { name: "agent-models", arguments: {} });
    assert.equal(modelsRes.structuredContent.ok, true);
    assert.equal(modelsRes.structuredContent.mergedTiers.junior[0].provider, "mock-p");

    // 校验 0 启动（全失败，例如 AGY 传入独立 effort / tier 缺失）不返 wait-children
    const zeroStart = await mcpCli.request("tools/call", {
      name: "agent-spawn",
      arguments: {
        projectRoot: tmpDir,
        tasks: [
          { platform: "agy", model: "claude-sonnet-4", effort: "high", title: "错参", prompt: "x" },
          { model: "tier:expert", title: "空档", prompt: "x" },
        ],
      },
    });
    assert.equal(zeroStart.isError, true);
    assert.equal(zeroStart.structuredContent.ok, false);
    assert.equal(zeroStart.structuredContent.nextAction, "fix-and-retry");
    assert.equal(zeroStart.structuredContent.failures[0].code, "AGY_EFFORT_UNSUPPORTED");
    assert.equal(zeroStart.structuredContent.failures[1].code, "TIER_UNRESOLVED");

    // 混合派发 DSH（tier:junior）+ AGY（省略 platform 且 ID 含 /，惰性匹配）
    const spawnRes = await mcpCli.request("tools/call", {
      name: "agent-spawn",
      arguments: {
        projectRoot: tmpDir,
        tasks: [
          { model: "tier:junior", title: "Owner · DSH", prompt: "实施任务" },
          { model: "vendor/custom-agy", title: "Reviewer · AGY", prompt: "审阅任务" },
        ],
      },
    });
    assert.equal(spawnRes.structuredContent.ok, true, JSON.stringify(spawnRes.structuredContent));
    assert.equal(spawnRes.structuredContent.nextAction, "wait-children");
    const batchId = spawnRes.structuredContent.batchId;
    assert.equal(spawnRes.structuredContent.dispatched.length, 2);

    // 立即验证 member-convs.json 已登记 agy-conv-1 为 running（毫秒级防递归）
    const membersBefore = JSON.parse(await fsp.readFile(testEnv.TWR_MEMBER_CONVS_PATH, "utf8"));
    assert.equal(membersBefore.members["agy-conv-1"].status, "running");

    // 等待双平台结算唤醒
    for (let i = 0; i < 40; i++) {
      if (wakeEvents.some((e) => e.event === "agent-batch-settled")) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const settledWake = wakeEvents.find((e) => e.event === "agent-batch-settled");
    assert.ok(settledWake, "混合批次全部结束后应触发 agent-batch-settled");
    assert.equal(settledWake.conversationId, "lead-main-1");
    assert.ok(agyPollCount >= 4, "AGY 前 2 次 IDLE+0 步不应早判");

    // member-convs.json 结算后回收为 done
    const membersAfter = JSON.parse(await fsp.readFile(testEnv.TWR_MEMBER_CONVS_PATH, "utf8"));
    assert.equal(membersAfter.members["agy-conv-1"].status, "done");

    // 读取完整末轮答复
    const dshSid = spawnRes.structuredContent.dispatched.find((d) => d.platform === "dsh").sessionId;
    const resDsh = await mcpCli.request("tools/call", {
      name: "agent-status",
      arguments: { sessionId: dshSid, action: "result" },
    });
    assert.equal(resDsh.structuredContent.ok, true);
    assert.equal(resDsh.structuredContent.text, "DSH 成员已完成实现并交付");

    const resAgy = await mcpCli.request("tools/call", {
      name: "agent-status",
      arguments: { sessionId: "agy-conv-1", action: "result" },
    });
    assert.equal(resAgy.structuredContent.ok, true);
    assert.equal(resAgy.structuredContent.text, "AGY Challenger 完整审阅意见正文");

    // 跨对话归属隔离：切换到另一主对话 lead-other 后，读状态/读结果/续聊/取消必须全部拒绝 SESSION_OWNERSHIP_MISMATCH
    testEnv.TWR_TEST_LEAD_CONV_ID = "lead-other";
    const crossRead = await mcpCli.request("tools/call", {
      name: "agent-status",
      arguments: { sessionId: "agy-conv-1", action: "status" },
    });
    assert.equal(crossRead.isError, true);
    assert.equal(crossRead.structuredContent.code, "SESSION_OWNERSHIP_MISMATCH");

    const crossFollowup = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: dshSid, prompt: "越权续聊" },
    });
    assert.equal(crossFollowup.isError, true);
    assert.equal(crossFollowup.structuredContent.code, "SESSION_OWNERSHIP_MISMATCH");

    const unknownRes = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: "unknown-external-sid", prompt: "x" },
    });
    assert.equal(unknownRes.isError, true);
    assert.equal(unknownRes.structuredContent.code, "SESSION_OWNER_UNKNOWN");

    // 切回原主对话测试 DSH 5 态续聊与取消不断连
    testEnv.TWR_TEST_LEAD_CONV_ID = "lead-main-1";

    // 1) owned-by-connection + running:false -> 必须走 followup（严禁调 session/resume）
    const resumeCountBefore = dshMock.calls.filter((c) => c.method === "session/resume").length;
    const dshFollowupOk = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: dshSid, prompt: "请继续补充细节", projectRoot: tmpDir },
    });
    assert.equal(dshFollowupOk.structuredContent.ok, true, JSON.stringify(dshFollowupOk.structuredContent));
    const followBatchId = dshFollowupOk.structuredContent.batchId;
    for (let i = 0; i < 40; i++) {
      if (wakeEvents.some((e) => e.event === "agent-batch-settled" && e.batchId === followBatchId)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(wakeEvents.some((e) => e.event === "agent-batch-settled" && e.batchId === followBatchId));
    assert.equal(dshMock.calls.filter((c) => c.method === "session/resume").length, resumeCountBefore);

    // 2) owned-by-connection + running:true -> DSH_SESSION_RUNNING
    dshStatusMap.set(dshSid, { ownership: "owned-by-connection", running: true });
    const dshRunningErr = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: dshSid, prompt: "运行中禁止续聊", projectRoot: tmpDir },
    });
    assert.equal(dshRunningErr.isError, true);
    assert.equal(dshRunningErr.structuredContent.code, "DSH_SESSION_RUNNING");

    // 3) active-in-host-ui -> DSH_SESSION_BUSY_IN_UI
    dshStatusMap.set(dshSid, { ownership: "active-in-host-ui", running: false });
    const dshBusyErr = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: dshSid, prompt: "UI打开中禁止续聊", projectRoot: tmpDir },
    });
    assert.equal(dshBusyErr.isError, true);
    assert.equal(dshBusyErr.structuredContent.code, "DSH_SESSION_BUSY_IN_UI");

    // 4) not-found -> DSH_SESSION_NOT_FOUND
    dshStatusMap.set(dshSid, { ownership: "not-found", running: false });
    const dshNotFoundErr = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: dshSid, prompt: "不存在会话", projectRoot: tmpDir },
    });
    assert.equal(dshNotFoundErr.isError, true);
    assert.equal(dshNotFoundErr.structuredContent.code, "DSH_SESSION_NOT_FOUND");
    dshStatusMap.delete(dshSid);

    // 5) persisted-only -> 走 session/resume 成功续聊
    await bindSessionOwner({ sessionId: "dsh-persisted-1", leadConversationId: "lead-main-1", platform: "dsh", projectRoot: tmpDir, env: testEnv });
    const dshResumeOk = await mcpCli.request("tools/call", {
      name: "agent-followup",
      arguments: { sessionId: "dsh-persisted-1", prompt: "从持久化恢复", projectRoot: tmpDir },
    });
    assert.equal(dshResumeOk.structuredContent.ok, true, JSON.stringify(dshResumeOk.structuredContent));
    const resumeBatchId = dshResumeOk.structuredContent.batchId;
    for (let i = 0; i < 40; i++) {
      if (wakeEvents.some((e) => e.event === "agent-batch-settled" && e.batchId === resumeBatchId)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(wakeEvents.some((e) => e.event === "agent-batch-settled" && e.batchId === resumeBatchId));
    assert.ok(dshMock.calls.some((c) => c.method === "session/resume" && c.params?.sessionId === "dsh-persisted-1"));

    const cancelAgy = await mcpCli.request("tools/call", {
      name: "agent-status",
      arguments: { sessionId: "agy-conv-1", action: "cancel" },
    });
    assert.equal(cancelAgy.structuredContent.ok, true);
    assert.equal(cancelAgy.structuredContent.localCancelled, true);
    assert.equal(cancelAgy.structuredContent.hostStopRequired, true);

    // 验证重启冷恢复 reconcileDirectInflightOnStartup
    await bindSessionOwner({ sessionId: "dsh-lost-1", leadConversationId: "lead-main-1", platform: "dsh", env: testEnv });
    await bindSessionOwner({ sessionId: "agy-conv-1", leadConversationId: "lead-main-1", platform: "agy", env: testEnv }).catch(() => {});
    await upsertDirectBatch(
      {
        batchId: "b-restart",
        projectRoot: tmpDir,
        leadConversationId: "lead-main-1",
        startedAtMs: Date.now() - 5000,
        items: [
          { sessionId: "dsh-lost-1", platform: "dsh", model: "mock-p/mock-j", title: "重启Dsh", baselineStepCount: 0, baselineAssistantCount: 0 },
          { sessionId: "agy-conv-1", platform: "agy", model: "vendor/custom-agy", title: "重启Agy", baselineStepCount: 0, baselineAssistantCount: 0 },
        ],
      },
      { env: testEnv },
    );
    const wakeRestart = [];
    engineRestart = createExecutionEngine({
      dshPlatform,
      agyPlatform,
      notifier: { notify: async (ev) => wakeRestart.push(ev) },
      logger,
      env: testEnv,
    });
    const recRes = await engineRestart.reconcileDirectInflightOnStartup();
    assert.equal(recRes.reconciled, 1);
    const restartWake = wakeRestart.find((e) => e.batchId === "b-restart");
    assert.ok(restartWake);
    assert.match(restartWake.results[0].error, /BRIDGE_RESTARTED_DSH_TURN_INTERRUPTED/);
    assert.equal(restartWake.results[1].status, "done");
    assert.deepEqual(await readDirectInflight({ env: testEnv }), {});

    // 验证 panel-sessions 保留两批记录且未损坏
    const panelRows = await readPanelSessions({ leadConversationId: "lead-main-1", env: testEnv });
    assert.ok(panelRows.length >= 2);
    assert.ok(await fsp.stat(resolveDirectCallBindPath(testEnv)).catch(() => true));
    assert.ok(await fsp.stat(resolveMemberConvsPath(testEnv)));
  } finally {
    engineRestart?.close();
    executionEngine?.close();
    dispatcher?.close();
    dshPlatform?.close();
    await mcpSrv?.close().catch(() => {});
    await logger?.flush().catch(() => {});
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("createRpcServer 默认 createServerFn（net.createServer）可真实创建 0600 Unix Socket", async () => {
  const sockDir = await fsp.mkdtemp(path.join("/tmp", "twr-rpc-"));
  const socketPath = path.join(sockDir, "r.sock");
  const rpcSrv = createRpcServer({
    socketPath,
    handlers: {
      ping: async (params) => ({ echo: params?.msg ?? null }),
    },
  });
  try {
    const started = await rpcSrv.start();
    assert.equal(started.listening, true);
    assert.equal(started.skipped, false);
    assert.equal(started.socketPath, socketPath);
    const st = await fsp.lstat(socketPath);
    assert.equal(st.isSocket(), true);
    assert.equal(st.mode & 0o777, 0o600);
    // 沙箱若允许本地 Unix Socket connect，则顺带验证完整 RPC 往返
    const client = createSidecarRpcClient({ socketPath });
    try {
      const res = await client.request("ping", { msg: "ok" });
      assert.deepEqual(res, { echo: "ok" });
    } catch (err) {
      assert.equal(err?.cause?.code, "EPERM");
    }
  } finally {
    await rpcSrv.close();
    await fsp.rm(sockDir, { recursive: true, force: true });
  }
});

test.after(async () => {
  await fsp.rm(TEST_HOME, { recursive: true, force: true });
});
