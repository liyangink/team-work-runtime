import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import test from "node:test";

// 隔离用户公共规则根目录，避免测试进程读取本机真实 ~/.team-work/rules
process.env.HOME = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-agy-wake-home-"));

import {
  attachWakeConnection,
  buildAgentApiInvocation,
  createWakeupServer,
  defaultWakeSocketPath,
  formatWakeMessage,
} from "../agy/sidecars/twr-wakeup/index.mjs";
import { convMapKey, readConversationId, writeConversationId } from "../mcp/conv-map.mjs";
import { createDispatcher } from "../mcp/dispatcher.mjs";
import { createWakeNotifier, defaultWakeSocketPath as notifierDefaultWakePath } from "../mcp/notifier.mjs";
import { DshAcpPlatform } from "../mcp/platforms/dsh-acp.mjs";
import { PlatformRegistry } from "../mcp/platforms/registry.mjs";
import { executeParsedCommand } from "../runtime-v3/cli.mjs";
import { withTerminalConfig } from "../runtime-v3/domain/caller-context.mjs";
import { parseCommand } from "../runtime-v3/help/parse.mjs";
import { makeProject } from "./support/v3-fixtures.mjs";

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
      off: (ev, fn) => {
        if (ev === "close") {
          const idx = closeCbs.indexOf(fn);
          if (idx >= 0) closeCbs.splice(idx, 1);
          return;
        }
        return ev === "drain" ? outStream.off?.(ev, fn) : inStream.off?.(ev, fn);
      },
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

function startSimpleMockDsh({ onPrompt } = {}) {
  const { client, server } = createDuplexPair();
  const decoder = new StringDecoder("utf8");
  let buf = "";
  let seq = 0;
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
      if (msg.method === "dsh/configure_connection") {
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, ...msg.params } });
      } else if (msg.method === "dsh/get_plugin_config") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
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
        });
      } else if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === "session/new") {
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: `acp-wake-${++seq}` } });
      } else if (msg.method === "session/set_config_option") {
        send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: [] } });
      } else if (msg.method === "dsh/session_rename") {
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
      } else if (msg.method === "session/prompt") {
        void Promise.resolve(onPrompt?.(msg.params)).then(
          (res) => send({ jsonrpc: "2.0", id: msg.id, result: res ?? { stopReason: "end_turn" } }),
          (err) => send({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(err?.message ?? err) } }),
        );
      }
    }
  });
  return { clientStream: client, serverStream: server };
}

test("1. conv-map 并发原子写入、同仓不同任务隔离、64 条 LRU 裁剪与环境变量回退", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-conv-map-"));
  const mapPath = path.join(tmpDir, "agy-conv-map.json");
  try {
    // 并发写 70 条不同条目验证无覆盖丢写与按 updatedAt 保留 64 条
    await Promise.all(
      Array.from({ length: 70 }, (_, idx) =>
        writeConversationId({
          projectRoot: "/tmp/proj-a",
          task: `task-${idx}`,
          conversationId: `conv-${idx}`,
          mapPath,
          now: 1000 + idx,
        }),
      ),
    );
    const saved = JSON.parse(await fsp.readFile(mapPath, "utf8"));
    assert.equal(Object.keys(saved.entries).length, 64);
    assert.equal((await fsp.stat(mapPath)).mode & 0o777, 0o600);
    // 最早的 0~5 应已被裁剪，最新 69 必须存在
    assert.equal(saved.entries[convMapKey("/tmp/proj-a", "task-0")], undefined);
    assert.equal(await readConversationId({ projectRoot: "/tmp/proj-a", task: "task-69", mapPath, env: {} }), "conv-69");
    assert.equal(await readConversationId({ projectRoot: "/tmp/proj-a", task: "task-68", mapPath, env: {} }), "conv-68");

    // 同仓不同任务或未知任务未命中时回退 ANTIGRAVITY_CONVERSATION_ID
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/proj-a", task: "unmapped", mapPath, env: { ANTIGRAVITY_CONVERSATION_ID: "env-conv-fallback" } }),
      "env-conv-fallback",
    );
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/proj-a", task: "unmapped", mapPath, env: {} }),
      undefined,
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test("2. agy/hooks/record-conv.mjs 子进程实测：合法写入、0600 权限及异常 fail-open", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-hook-"));
  const mapPath = path.join(tmpDir, "conv.json");
  const scriptPath = path.resolve(process.cwd(), "agy/hooks/record-conv.mjs");

  try {
    const okRes = await runHookProcess(
      scriptPath,
      JSON.stringify({
        conversationId: "conv-live-123",
        toolCall: {
          name: "mcp_team-work-runtime_tw-dispatch",
          args: { projectRoot: "/tmp/work-demo", task: "t-hook" },
        },
      }),
      { TWR_CONV_MAP_PATH: mapPath },
    );
    assert.equal(okRes.code, 0);
    assert.equal(okRes.stdout, '{"decision":"allow"}\n');
    assert.equal((await fsp.stat(mapPath)).mode & 0o777, 0o600);
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/work-demo", task: "t-hook", mapPath, env: {} }),
      "conv-live-123",
    );

    // 多子进程并发拉起 Hook 写同一 agy-conv-map.json（测试跨进程独占锁防覆盖丢失）
    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        runHookProcess(
          scriptPath,
          JSON.stringify({
            conversationId: `conv-p-${idx}`,
            toolCall: {
              name: "mcp_team-work-runtime_tw-dispatch",
              args: idx % 2 === 0
                ? JSON.stringify({ projectRoot: "/tmp/work-par", task: `t-par-${idx}` })
                : { projectRoot: "/tmp/work-par", task: `t-par-${idx}` },
            },
          }),
          { TWR_CONV_MAP_PATH: mapPath },
        ).then((r) => assert.equal(r.code, 0)),
      ),
    );
    for (let idx = 0; idx < 12; idx++) {
      assert.equal(
        await readConversationId({ projectRoot: "/tmp/work-par", task: `t-par-${idx}`, mapPath, env: {} }),
        `conv-p-${idx}`,
      );
    }

    // 非 tw-dispatch 工具即使携带 projectRoot/task 也不得写入映射
    const ignored = await runHookProcess(
      scriptPath,
      JSON.stringify({
        conversationId: "conv-should-ignore",
        toolCall: { name: "mcp_team-work-runtime_tw-progress", args: { projectRoot: "/tmp/work-demo", task: "t-ignored" } },
      }),
      { TWR_CONV_MAP_PATH: mapPath },
    );
    assert.equal(ignored.code, 0);
    assert.equal(await readConversationId({ projectRoot: "/tmp/work-demo", task: "t-ignored", mapPath, env: {} }), undefined);

    // call_mcp_tool 包装载荷（PascalCase ToolName + JSON 字符串 Arguments，以及带额外引号的 ToolName）
    const wrappedCall = await runHookProcess(
      scriptPath,
      JSON.stringify({
        conversationId: "conv-wrapped-call",
        toolCall: {
          name: "call_mcp_tool",
          args: {
            ServerName: "team-work-runtime_team-work-runtime",
            ToolName: "tw-dispatch",
            Arguments: JSON.stringify({ projectRoot: "/tmp/work-wrapped", task: "t-wrapped" }),
          },
        },
      }),
      { TWR_CONV_MAP_PATH: mapPath },
    );
    assert.equal(wrappedCall.code, 0);
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/work-wrapped", task: "t-wrapped", mapPath, env: {} }),
      "conv-wrapped-call",
    );

    const wrappedQuoted = await runHookProcess(
      scriptPath,
      JSON.stringify({
        conversationId: "conv-wrapped-quoted",
        toolCall: {
          name: "call_mcp_tool",
          args: {
            ServerName: "\"team-work-runtime_team-work-runtime\"",
            ToolName: "\"tw-dispatch\"",
            Arguments: JSON.stringify({ projectRoot: "/tmp/work-wrapped", task: "t-wrapped-quoted" }),
          },
        },
      }),
      { TWR_CONV_MAP_PATH: mapPath },
    );
    assert.equal(wrappedQuoted.code, 0);
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/work-wrapped", task: "t-wrapped-quoted", mapPath, env: {} }),
      "conv-wrapped-quoted",
    );

    // mcp_tool 包装载荷（camelCase toolName + 对象 arguments）
    const wrappedMcpTool = await runHookProcess(
      scriptPath,
      JSON.stringify({
        conversationId: "conv-mcp-tool",
        toolCall: {
          name: "mcp_tool",
          args: {
            toolName: "tw-dispatch",
            arguments: { projectRoot: "/tmp/work-wrapped", task: "t-mcp-tool" },
          },
        },
      }),
      { TWR_CONV_MAP_PATH: mapPath },
    );
    assert.equal(wrappedMcpTool.code, 0);
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/work-wrapped", task: "t-mcp-tool", mapPath, env: {} }),
      "conv-mcp-tool",
    );

    // call_mcp_tool 包装非派发工具不得写入映射
    const wrappedIgnored = await runHookProcess(
      scriptPath,
      JSON.stringify({
        conversationId: "conv-wrapped-ignored",
        toolCall: {
          name: "call_mcp_tool",
          args: {
            ToolName: "tw-progress",
            Arguments: JSON.stringify({ projectRoot: "/tmp/work-wrapped", task: "t-wrapped-ignored" }),
          },
        },
      }),
      { TWR_CONV_MAP_PATH: mapPath },
    );
    assert.equal(wrappedIgnored.code, 0);
    assert.equal(
      await readConversationId({ projectRoot: "/tmp/work-wrapped", task: "t-wrapped-ignored", mapPath, env: {} }),
      undefined,
    );

    // 畸形 JSON 或缺失字段必须 fail-open 返回 allow 且退出码 0
    for (const badInput of ["{not-json", JSON.stringify({ conversationId: "x", toolCall: { args: {} } })]) {
      const badRes = await runHookProcess(scriptPath, badInput, { TWR_CONV_MAP_PATH: mapPath });
      assert.equal(badRes.code, 0);
      assert.equal(badRes.stdout, '{"decision":"allow"}\n');
    }
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});

test("3. mcp/notifier + twr-wakeup Sidecar：ACK 重试、超长帧/畸形拒收、agentapi 参数构造与消息脱敏格式化", async () => {
  assert.equal(defaultWakeSocketPath({}), notifierDefaultWakePath({}));
  assert.throws(() => createWakeupServer({ socketPath: "/tmp/" + "x".repeat(100) + ".sock" }), /99/);

  // 验证 agentapi 命令构造（ANTIGRAVITY_AGENTAPI_EXE 首参必须为 "agentapi"）
  const invExe = buildAgentApiInvocation({
    conversationId: "conv-1",
    title: "TWR 波次结项 #t1",
    content: "hello",
    env: { ANTIGRAVITY_AGENTAPI_EXE: "/opt/agy/language_server", TWR_WAKE_AS_USER: "1" },
  });
  assert.equal(invExe.command, "/opt/agy/language_server");
  assert.deepEqual(invExe.args, ["agentapi", "send-message", "--title=TWR 波次结项 #t1", "--as-user", "conv-1", "hello"]);

  const invDefault = buildAgentApiInvocation({ conversationId: "conv-2", title: "hi", content: "c", env: {} });
  assert.equal(invDefault.command, "agentapi");
  assert.deepEqual(invDefault.args, ["send-message", "--title=hi", "conv-2", "c"]);

  // 端到端内存流：第 1 次断连无 ACK，第 2 次连接 twr-wakeup 返回 { ack: true } 并触发 onEvent
  let attemptSeq = 0;
  const receivedEvents = [];
  const notifier = createWakeNotifier({
    maxRetries: 3,
    retryDelaysMs: [10, 10],
    ackTimeoutMs: 500,
    connectStream: async () => {
      attemptSeq++;
      const { client, server } = createDuplexPair();
      if (attemptSeq === 1) {
        server.destroy();
        return client;
      }
      attachWakeConnection({
        socket: server,
        onEvent: (ev) => receivedEvents.push(ev),
      });
      return client;
    },
  });

  const longSummary = "Bearer secret-token-abc " + "A".repeat(260);
  const res = await notifier.notify({
    event: "wave-settled",
    task: "demo",
    projectRoot: "/tmp/proj/" + "sub/".repeat(70) + "end",
    waveId: "wv-1",
    conversationId: "conv-1",
    results: [{ key: "d1", role: "owner", package: "p1", reported: false, stopReason: "end_turn", fallbackSummary: longSummary }],
    nextStatus: { status: "ready", readyRef: "r-1", pendingDecisionCount: 0 },
  });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(receivedEvents.length, 1);
  assert.ok(receivedEvents[0].results[0].fallbackSummary.length <= 200);
  assert.equal(receivedEvents[0].results[0].fallbackSummary.includes("secret-token-abc"), false, "唤醒载荷必须脱敏凭据");

  const formatted = formatWakeMessage(receivedEvents[0]);
  assert.equal(formatted.title, "TWR 波次结项 #demo");
  assert.match(formatted.content, /未正式交卷/);
  assert.match(formatted.content, /tw-dispatch/);
  assert.equal(formatted.content.includes("secret-token-abc"), false, "格式化消息不得含未脱敏凭据");
  assert.ok(formatted.content.includes("/end"), "超长 projectRoot 路径不得被截断");

  const stallFormatted = formatWakeMessage({ event: "wave-stall-warning", task: "demo", projectRoot: "/tmp/proj", key: "d1", role: "owner", idleSec: 610 });
  assert.match(stallFormatted.content, /tw-progress/);

  const restartFormatted = formatWakeMessage({ event: "mcp-restarted-interrupted", task: "demo", projectRoot: "/tmp/proj", keys: [{ key: "d1" }] });
  assert.match(restartFormatted.content, /wait-inflight/);

  // 半包拆分、多行粘连与 ACK 超时重试测试
  const pairFrag = createDuplexPair();
  const fragEvents = [];
  const wakeFrag = attachWakeConnection({ socket: pairFrag.server, onEvent: (ev) => fragEvents.push(ev) });
  const fragChunks = [];
  pairFrag.client.on("data", (d) => fragChunks.push(d.toString("utf8")));
  const p1 = JSON.stringify({ event: "wave-settled", task: "f1" });
  const p2 = JSON.stringify({ event: "wave-settled", task: "f2" });
  // 半包发送 p1
  pairFrag.client.write(p1.slice(0, 10));
  pairFrag.client.write(p1.slice(10) + "\n" + p2 + "\n");
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(fragEvents.length, 2);
  assert.equal(fragChunks.join("").match(/"ack":true/g)?.length, 2);
  await wakeFrag.close();

  // 对端首轮沉默触发 ackTimeoutMs 超时重试，第 2 轮返回 ACK 成功
  let timeoutRound = 0;
  const timeoutNotifier = createWakeNotifier({
    maxRetries: 2,
    retryDelaysMs: [10],
    ackTimeoutMs: 40,
    connectStream: async () => {
      timeoutRound++;
      const { client, server } = createDuplexPair();
      if (timeoutRound === 1) return client; // 不回复 ACK 触发超时
      attachWakeConnection({ socket: server });
      return client;
    },
  });
  const timeoutRes = await timeoutNotifier.notify({ event: "wave-settled", task: "to" });
  assert.equal(timeoutRes.ok, true);
  assert.equal(timeoutRes.attempts, 2);

  // Sidecar 对畸形 JSON 返回 { ack: false, error: "PARSE_ERROR" }；同一 chunk 先合法行再超长行，合法前置行不得丢失
  const pairBad = createDuplexPair();
  const badValidEvents = [];
  const wakeBad = attachWakeConnection({ socket: pairBad.server, maxFrameBytes: 64, onEvent: (ev) => badValidEvents.push(ev) });
  const badChunks = [];
  pairBad.client.on("data", (d) => badChunks.push(d.toString("utf8")));
  pairBad.client.write("{bad\n");
  await new Promise((r) => setTimeout(r, 20));
  assert.match(badChunks.join(""), /PARSE_ERROR/);
  pairBad.client.write('{"task":"pre-ok"}\n' + "x".repeat(80) + "\n");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(badValidEvents.length, 1);
  assert.equal(badValidEvents[0].task, "pre-ok");
  assert.match(badChunks.join(""), /"ack":true/);
  assert.match(badChunks.join(""), /FRAME_TOO_LARGE/);
  await wakeBad.close();

  // 真实短路径 Unix Socket 生命周期：0600 权限、stale 清理、活实例跳过防误删、EPERM 显式报错与正常回收
  const shortDir = await fsp.mkdtemp("/tmp/tw-wk-");
  const sockPath = path.join(shortDir, "wake.sock");
  let srv1 = null;
  let srv2 = null;
  try {
    await fsp.writeFile(sockPath, "stale");
    const realEvents = [];
    srv1 = createWakeupServer({ socketPath: sockPath, onEvent: (ev) => realEvents.push(ev) });
    let s1;
    try {
      s1 = await srv1.start();
    } catch (err) {
      if (err?.code !== "EPERM") throw err;
      // macOS sandbox-exec 拒网沙箱禁用了 AF_UNIX bind：保留 stale 文件并注入轻量 serverFactory 续验全部生命周期语义
      await fsp.writeFile(sockPath, "stale");
      srv1 = createWakeupServer({
        socketPath: sockPath,
        onEvent: (ev) => realEvents.push(ev),
        probeSocket: async () => ({ alive: false, code: "ENOTSOCK" }),
        createServerFn: () => {
          const fake = new EventEmitter();
          fake.listen = (p, cb) => {
            fs.writeFileSync(p, "");
            process.nextTick(cb);
          };
          fake.close = (cb) => process.nextTick(cb);
          return fake;
        },
      });
      s1 = await srv1.start();
    }
    assert.equal(s1.listening, true);
    const sockStat = fs.lstatSync(sockPath);
    assert.ok(sockStat.isSocket() || fs.readFileSync(sockPath, "utf8") === "");
    assert.equal(sockStat.mode & 0o777, 0o600);

    // 活实例存在时第 2 实例跳过且 close() 不误删第 1 实例的 .sock（通过 probeSocket 注入兼顾默认沙箱禁止 connect 限制）
    srv2 = createWakeupServer({ socketPath: sockPath, probeSocket: async () => ({ alive: true }) });
    const s2 = await srv2.start();
    assert.equal(s2.listening, false);
    assert.equal(s2.skipped, true);
    await srv2.close();
    assert.equal(fs.existsSync(sockPath), true);

    // 验证 EPERM/EACCES 探活失败明确抛出权限错误而不裸抛 EADDRINUSE
    const srvPerm = createWakeupServer({ socketPath: sockPath, probeSocket: async () => ({ alive: false, code: "EPERM" }) });
    await assert.rejects(srvPerm.start(), /权限被拒.*EPERM/);

    await srv1.close();
    assert.equal(fs.existsSync(sockPath), false);
  } finally {
    await Promise.allSettled([srv1?.close(), srv2?.close()]);
    await fsp.rm(shortDir, { recursive: true, force: true });
  }

  // 全失败时绝不抛异常阻断调度
  const failNotifier = createWakeNotifier({
    maxRetries: 2,
    retryDelaysMs: [5],
    connectStream: async () => { throw new Error("socket down"); },
  });
  const failOut = await failNotifier.notify({ event: "wave-settled", task: "t" });
  assert.equal(failOut.ok, false);
  assert.equal(failOut.attempts, 2);
});

test("4. dispatcher M2 集成：自动绑定 convMap、看门狗静默单次告警与重启中断对账清理", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-m2-disp-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpHome, "mcp-inflight.json");
  const convMapPath = path.join(tmpHome, "agy-conv-map.json");

  try {
    let releasePrompt;
    const mock = startSimpleMockDsh({
      onPrompt: () => new Promise((resolve) => { releasePrompt = resolve; }),
    });
    const notifyEvents = [];
    const runner = new DshAcpPlatform({ connectStream: async () => mock.clientStream, checkTwBinary: async () => {} });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runner);
    const dispatcher = createDispatcher({
      registry,
      inflightIndexPath,
      convMapPath,
      notifier: { notify: async (ev) => { notifyEvents.push(ev); return { ok: true }; } },
      watchdogIntervalMs: 25,
      stallThresholdMs: 15,
    });
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveConfigRecord("dsh"));

    // 写入当前对话映射（验证不需要调用方手传 conversationId）
    await writeConversationId({ projectRoot, task: "wdog", conversationId: "conv-from-hook-99", mapPath: convMapPath });

    const call = (argv) => withTerminalConfig(snap, () => executeParsedCommand(parseCommand(argv, { allowGlobal: false }), { projectRoot }));
    await call(["open", "--name", "wdog", "--objective", "M2 看门狗", "--entry", "code-review", "--raw-requirement", "R.md", "--expert-review", "skip"]);
    await call(["plan", "--task", "wdog", "--path", "R.md", "--user-quote", "ok"]);
    const fp = await call(["dispatch-plan", "--task", "wdog"]);
    if (fp.stop === "awaiting-user") {
      const card = fp.pendingDecisions?.[0] ?? fp.card;
      const acc = card.choices.find((c) => /确认|同意|批准/.test(c.label));
      await call(["decide", "--task", "wdog", "--decision-id", card.decisionId, "--choice", String(acc.n), "--user-quote", "ok"]);
    }

    // 传入末尾带斜杠路径，验证路径自动归一化后与 conv-map 精确匹配
    const nb = await dispatcher.runDispatch({ task: "wdog", projectRoot: projectRoot + path.sep });
    const dr = await dispatcher.runDispatch({ task: "wdog", projectRoot: projectRoot + path.sep, ready: nb.ready.ref, brief: { [nb.ready.slots[0].slot]: "check" } });
    assert.equal(dr.ok, true);

    // 验证 mcp-inflight.json 自动带入 conversationId（且已归一化不带末尾斜杠）
    const savedBefore = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(savedBefore[0].conversationId, "conv-from-hook-99");
    assert.equal(savedBefore[0].projectRoot, path.resolve(projectRoot));

    // 等待看门狗至少触发 2 个 tick，但同一个 key 仅发 1 次 wave-stall-warning
    await new Promise((r) => setTimeout(r, 90));
    const stallWarnings = notifyEvents.filter((e) => e.event === "wave-stall-warning");
    assert.equal(stallWarnings.length, 1);
    assert.equal(stallWarnings[0].conversationId, "conv-from-hook-99");

    // 模拟重启恢复：记录故意不写 conversationId 验证从 convMap 回退读取；且加入已删除项目的僵尸条目应自动清理
    const cleanRow = { ...savedBefore[0] };
    delete cleanRow.conversationId;
    await fsp.writeFile(
      inflightIndexPath,
      JSON.stringify([
        cleanRow,
        { projectRoot, task: "wdog", waveId: "wv-old", key: "stale-nonexistent", sessionId: "s-old" },
        { projectRoot: "/tmp/nonexistent-deleted-repo-twr", task: "ghost", waveId: "wv-g", key: "k-g", sessionId: "s-g" },
      ], null, 2),
    );
    const restartedEvents = [];
    const dispatcher2 = createDispatcher({
      registry,
      inflightIndexPath,
      convMapPath,
      notifier: { notify: async (ev) => { restartedEvents.push(ev); return { ok: true }; } },
    });
    const recSummary = await dispatcher2.reconcileInterruptedOnStartup();
    assert.equal(recSummary.interruptedWaves, 1);
    assert.equal(recSummary.cleaned, 2);
    assert.equal(restartedEvents.length, 1);
    assert.equal(restartedEvents[0].event, "mcp-restarted-interrupted");
    assert.equal(restartedEvents[0].conversationId, "conv-from-hook-99");
    const savedAfterRec = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(savedAfterRec.length, 1);

    // 恢复 savedBefore 到索引后释放 prompt 正常结算，activeWaveCount 归零，wave-settled 带上 conversationId
    releasePrompt?.({ stopReason: "end_turn" });
    for (let i = 0; i < 30 && !notifyEvents.some((e) => e.event === "wave-settled"); i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    const settled = notifyEvents.find((e) => e.event === "wave-settled");
    assert.ok(settled);
    assert.equal(settled.conversationId, "conv-from-hook-99");
    assert.equal(dispatcher.activeWaveCount, 0);

    // 验证 dispatcher.close() 关停保护：成员在 close() 后才被 reject 时绝不清空 mcp-inflight.json、绝不错发 wave-settled
    const mockClose = startSimpleMockDsh({
      onPrompt: () => new Promise(() => {}),
    });
    const runnerClose = new DshAcpPlatform({ connectStream: async () => mockClose.clientStream, checkTwBinary: async () => {} });
    const regClose = new PlatformRegistry({ defaultPlatform: "dsh" }).register(runnerClose);
    const closeNotify = [];
    const dispClose = createDispatcher({
      registry: regClose,
      inflightIndexPath,
      convMapPath,
      env: { TWR_STALL_MS: "-1" }, // 验证非法负数阈值安全回退默认值，不瞬间误报
      watchdogIntervalMs: 25,
      notifier: { notify: async (ev) => { closeNotify.push(ev); return { ok: true }; } },
    });
    await call(["open", "--name", "wdclose", "--objective", "M2 关停保护", "--entry", "code-review", "--raw-requirement", "R.md", "--expert-review", "skip"]);
    await call(["plan", "--task", "wdclose", "--path", "R.md", "--user-quote", "ok"]);
    const nbC = await dispClose.runDispatch({ task: "wdclose", projectRoot });
    await dispClose.runDispatch({ task: "wdclose", projectRoot, ready: nbC.ready.ref, brief: { [nbC.ready.slots[0].slot]: "c" } });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(closeNotify.some((e) => e.event === "wave-stall-warning"), false, "负数 TWR_STALL_MS 不得瞬间误报");
    // 模拟 shutdown 顺序：先 dispatcher.close() 再 runner.close()
    dispClose.close();
    runnerClose.close();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(closeNotify.some((e) => e.event === "wave-settled"), false, "关停期间不得错发 wave-settled");
    const savedOnShutdown = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(savedOnShutdown.some((r) => r.task === "wdclose"), true, "关停期间不得误清 mcp-inflight.json 在途现场");

    dispatcher.close();
    dispatcher2.close();
    runner.close();
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    await fsp.rm(projectRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("5. agy/ 原生插件静态契约：无符号链接、无越界依赖、Manifest 与 snake_case 规范", async () => {
  const pkg = JSON.parse(await fsp.readFile(path.resolve(process.cwd(), "package.json"), "utf8"));
  const agyDir = path.resolve(process.cwd(), "agy");

  const pluginJson = JSON.parse(await fsp.readFile(path.join(agyDir, "plugin.json"), "utf8"));
  assert.equal(pluginJson.name, "team-work-runtime");
  assert.equal(pluginJson.version, pkg.version);
  for (const key of Object.keys(pluginJson)) {
    assert.ok(["name", "displayName", "description", "version", "suggestedPrompts", "logo", "author", "homepage", "repository", "disabled"].includes(key), `plugin.json 非法键: ${key}`);
  }

  const mcpCfg = JSON.parse(await fsp.readFile(path.join(agyDir, "mcp_config.json"), "utf8"));
  assert.equal(mcpCfg.mcpServers?.["team-work-runtime"]?.command, "tw-mcp");

  const hooksJson = JSON.parse(await fsp.readFile(path.join(agyDir, "hooks.json"), "utf8"));
  assert.ok(Array.isArray(hooksJson["twr-record-conversation"]?.PreToolUse));
  const hookMatcher = new RegExp(hooksJson["twr-record-conversation"].PreToolUse[0].matcher);
  assert.ok(hookMatcher.test("call_mcp_tool"));
  assert.ok(hookMatcher.test("mcp_tool"));
  assert.ok(hookMatcher.test("mcp_team-work-runtime_tw-dispatch"));

  const sidecarJson = JSON.parse(await fsp.readFile(path.join(agyDir, "sidecars/twr-wakeup/sidecar.json"), "utf8"));
  assert.equal(sidecarJson.restart_policy, "always");
  assert.equal(sidecarJson.command, "node");
  assert.deepEqual(sidecarJson.args, ["index.mjs"]);
  for (const key of Object.keys(sidecarJson)) {
    assert.match(key, /^[a-z][a-z0-9_]*$/, `sidecar.json 必须全 snake_case：${key}`);
  }

  const skillText = await fsp.readFile(path.join(agyDir, "skills/team-work/SKILL.md"), "utf8");
  assert.ok(skillText.startsWith("---\nname: team-work\n"));

  const dispatchSkillText = await fsp.readFile(path.join(agyDir, "skills/agent-dispatch/SKILL.md"), "utf8");
  assert.ok(dispatchSkillText.startsWith("---\nname: agent-dispatch\n"));

  // 遍历 agy/ 确认无符号链接且所有 JS 脚本不越界相对 import
  const allFiles = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const st = fs.lstatSync(full);
      assert.equal(st.isSymbolicLink(), false, `禁止符号链接：${full}`);
      if (st.isDirectory()) walk(full);
      else allFiles.push(full);
    }
  }
  walk(agyDir);
  assert.ok(allFiles.length >= 8);

  for (const f of allFiles) {
    if (!f.endsWith(".mjs") && !f.endsWith(".js")) continue;
    const src = await fsp.readFile(f, "utf8");
    const imports = [...src.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(spec.startsWith("node:"), `agy/ 自包含脚本只允许 node: 内置模块：${f} -> ${spec}`);
    }
  }
});
