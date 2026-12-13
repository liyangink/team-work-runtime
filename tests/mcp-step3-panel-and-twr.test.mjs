import assert from "node:assert/strict";
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import test from "node:test";

// 隔离临时 HOME，绝不读取本机真实配置或运行态目录
const TEST_HOME = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-step3-home-"));
process.env.HOME = TEST_HOME;

import {
  attachRpcConnection,
  createMemberStreamApiHandler,
  createMembersApiHandler,
  startPanelWebUi,
} from "../agy/sidecars/twr-wakeup/index.mjs";
import { createDispatcher } from "../mcp/dispatcher.mjs";
import { createExecutionEngine } from "../mcp/execution-engine.mjs";
import { appendMemberStreamEvent, getSessionOwner, readPanelSessions } from "../mcp/panel-projection.mjs";
import { AcpClient } from "../mcp/platforms/acp-client.mjs";
import { AgyConversationPlatform } from "../mcp/platforms/agy-conversation.mjs";
import { DshAcpPlatform } from "../mcp/platforms/dsh-acp.mjs";
import { PlatformRegistry } from "../mcp/platforms/registry.mjs";
import { createSidecarRpcClient } from "../mcp/sidecar-client.mjs";
import { executeParsedCommand, readTerminalDispatchRecord, tw as rawTw } from "../runtime-v3/cli.mjs";
import { withTerminalConfig } from "../runtime-v3/domain/caller-context.mjs";
import { validateTierSettings } from "../runtime-v3/dsh-map.mjs";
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

function createMockAgyRpcClient(handlers) {
  return createSidecarRpcClient({
    connectFn: async () => {
      const { client, server } = createDuplexPair();
      attachRpcConnection({ socket: server, handlers });
      return client;
    },
  });
}

function startMockDshServer({
  tiers = {
    junior: { provider: "dsh-p", model: "dsh-junior" },
    senior: { provider: "dsh-p", model: "dsh-senior" },
    expert: { provider: "dsh-p", model: "dsh-expert" },
  },
  onPrompt = null,
} = {}) {
  const { client, server } = createDuplexPair();
  const dec = new StringDecoder("utf8");
  let buf = "";
  let seq = 0;
  const send = (obj) => server.write(JSON.stringify(obj) + "\n");

  server.on("data", (chunk) => {
    buf += typeof chunk === "string" ? chunk : dec.write(chunk);
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (!Object.hasOwn(msg, "method")) continue;
      if (msg.method === "dsh/configure_connection" || msg.method === "initialize" || msg.method === "session/set_config_option" || msg.method === "dsh/session_rename") {
        send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
      } else if (msg.method === "dsh/get_plugin_config") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: { found: true, profile: "web", value: { tiers } },
        });
      } else if (msg.method === "session/new") {
        seq += 1;
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: `dsh-sess-${seq}` } });
      } else if (msg.method === "session/prompt") {
        Promise.resolve()
          .then(() => (onPrompt ? onPrompt(msg.params, send) : { stopReason: "end_turn" }))
          .then((res) => send({ jsonrpc: "2.0", id: msg.id, result: res ?? { stopReason: "end_turn" } }));
      }
    }
  });

  return { clientStream: client, serverStream: server };
}

async function openConfirmedTask(projectRoot, name, snapshot, { entry = "code-review", rolesArgs = [] } = {}) {
  const runCli = (argv) =>
    withTerminalConfig(snapshot, () =>
      executeParsedCommand(parseCommand(argv, { allowGlobal: false }), { projectRoot }),
    );
  const openRes = await runCli([
    "open",
    "--name",
    name,
    "--objective",
    "验证 Step 3 跨平台调度与面板",
    "--entry",
    entry,
    "--raw-requirement",
    "R.md",
    "--expert-review",
    "skip",
  ]);
  assert.equal(openRes.ok, true, JSON.stringify(openRes));
  if (rolesArgs.length > 0) {
    const roleRes = await runCli(["roles", "--task", name, ...rolesArgs]);
    assert.equal(roleRes.ok, true, JSON.stringify(roleRes));
  }
  const planRes = await runCli(["plan", "--task", name, "--path", "R.md", "--user-quote", "确认计划"]);
  assert.equal(planRes.ok, true, JSON.stringify(planRes));
  const firstPlan = await runCli(["dispatch-plan", "--task", name]);
  if (firstPlan.stop === "needs-brief") return;
  const intentCard = firstPlan.pendingDecisions?.[0] ?? firstPlan.card;
  assert.equal(intentCard?.kind, "intent", JSON.stringify(firstPlan));
  const acceptOpt = intentCard.choices.find((c) => /确认|同意|批准/.test(c.label));
  assert.ok(acceptOpt, JSON.stringify(intentCard.choices));
  const decRes = await runCli([
    "decide",
    "--task",
    name,
    "--decision-id",
    intentCard.decisionId,
    "--choice",
    String(acceptOpt.n),
    "--user-quote",
    "同意进入工作波次",
  ]);
  assert.equal(decRes.ok, true, JSON.stringify(decRes));
}

async function dispatchFirstWave(dispatcher, { task, projectRoot, conversationId, briefText = "请按 R.md 执行并交付" }) {
  const needBrief = await dispatcher.runDispatch({ task, projectRoot, conversationId });
  assert.equal(needBrief.stop, "needs-brief", JSON.stringify(needBrief));
  const slotKey = needBrief.ready.slots[0].slot;
  return dispatcher.runDispatch({
    task,
    projectRoot,
    conversationId,
    ready: needBrief.ready.ref,
    brief: { [slotKey]: briefText },
    note: "测试派发",
  });
}

test("1. Sidecar 观战面板：SDK 缺省静默降级、异常记日志、Mock SidecarApp 路由与多主对话零串台", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-step3-panel-"));
  const panelSessionsPath = path.join(tmpDir, "panel-sessions.json");
  const panelDir = path.resolve(process.cwd(), "agy/sidecars/twr-wakeup");

  try {
    // 1a) ERR_MODULE_NOT_FOUND 静默降级，不记 warn
    const warns1 = [];
    const resNotFound = await startPanelWebUi({
      importSdkFn: async () => {
        const e = new Error("Cannot find package 'sidecar_sdk'");
        e.code = "ERR_MODULE_NOT_FOUND";
        throw e;
      },
      logger: { warn: (...a) => warns1.push(a), info: () => {} },
    });
    assert.deepEqual(resNotFound, { started: false, reason: "sdk-not-found" });
    assert.equal(warns1.length, 0);

    // 1b) 非 ERR_MODULE_NOT_FOUND 错误记录日志且绝不抛出拖垮 Socket
    const warns2 = [];
    const resOtherErr = await startPanelWebUi({
      importSdkFn: async () => {
        throw new Error("boom-sdk");
      },
      logger: { warn: (...a) => warns2.push(a), info: () => {} },
    });
    assert.equal(resOtherErr.started, false);
    assert.equal(resOtherErr.reason, "error");
    assert.equal(warns2.length, 1);

    // 1c) 准备跨对话 + 跨波成员样本（含敏感 token 脱敏检查）
    await fsp.writeFile(
      panelSessionsPath,
      JSON.stringify({
        schemaVersion: 1,
        sessions: {
          "agy-run-1": {
            sessionId: "agy-run-1",
            leadConversationId: "lead-conv-A",
            mode: "twr",
            platform: "agy",
            task: "demo-task",
            waveId: "wv2",
            role: "challenger",
            package: "pkg-a",
            model: "claude-opus-4",
            title: "CR·Challenger@pkg-a · 审查 #demo-task",
            status: "running",
            stepCount: 2,
            lastActivity: "准备中",
            startedAt: "2026-12-12T10:00:00.000Z",
          },
          "dsh-done-1": {
            sessionId: "dsh-done-1",
            leadConversationId: "lead-conv-A",
            mode: "twr",
            platform: "dsh",
            task: "demo-task",
            waveId: "wv1",
            role: "owner",
            package: "pkg-a",
            model: "dsh-p/dsh-senior",
            title: "CR·Owner@pkg-a · 实施 #demo-task",
            status: "done",
            lastActivity: "已完成 token=secret_xyz_value",
            lastReplyPreview: "交付结果 Bearer top_secret_abc",
            startedAt: "2026-12-12T09:50:00.000Z",
            settledAt: "2026-12-12T09:55:00.000Z",
          },
          "agy-other-conv": {
            sessionId: "agy-other-conv",
            leadConversationId: "lead-conv-B",
            mode: "direct",
            platform: "agy",
            batchId: "b-other",
            model: "gemini-2.5-pro",
            title: "另一主对话成员",
            status: "running",
            startedAt: "2026-12-12T10:01:00.000Z",
          },
        },
      }),
    );

    const membersHandler = createMembersApiHandler({
      panelSessionsPath,
      rpcHandlers: {
        "agy/session_status": async ({ sessionId }) => ({
          exists: true,
          sessionId,
          runState: "RUN_STATE_RUNNING",
          running: true,
          stepCount: 9,
          lastActivity: "正在读代码 tool: read_file",
        }),
      },
    });

    // Mock SidecarApp 注册表
    const pages = new Map();
    const apis = new Map();
    let ran = false;
    class FakeResponse {
      constructor(body, opts = {}) {
        this.body = body;
        this.contentType = opts.contentType;
      }
    }
    class FakeSidecarApp {
      get config() {
        return { conversationId: "lead-conv-A" };
      }
      page(route, handler) {
        pages.set(route, handler);
      }
      api(route, handler, method = "POST") {
        apis.set(`${method}:${route}`, handler);
      }
      async run() {
        ran = true;
      }
      async close() {
        ran = false;
      }
    }

    const memberStreamHandler = createMemberStreamApiHandler({
      panelSessionsPath,
      streamsDir: path.join(tmpDir, "streams"),
      appDataDir: path.join(tmpDir, "appdata"),
    });

    const uiStarted = await startPanelWebUi({
      importSdkFn: async () => ({ SidecarApp: FakeSidecarApp, Response: FakeResponse }),
      panelDir,
      membersHandler,
      memberStreamHandler,
      logger: { info: () => {}, warn: () => {} },
    });
    assert.equal(uiStarted.started, true);
    assert.equal(ran, true);
    assert.equal(pages.has("/"), true);
    assert.equal(apis.has("GET:/panel.css"), true);
    assert.equal(apis.has("GET:/panel.js"), true);
    assert.equal(apis.has("GET:/api/twr/members"), true);
    assert.equal(apis.has("GET:/api/twr/member-stream"), true);

    const apiMembers = apis.get("GET:/api/twr/members");
    const snapA = await apiMembers({ conversationId: "lead-conv-A" });
    assert.equal(snapA.ok, true);
    assert.equal(snapA.unchanged, false);
    assert.equal(snapA.members.length, 2, "严格过滤仅返回当前主对话 A 的 2 位成员（跨波同屏）");
    assert.equal(snapA.members[0].sessionId, "agy-run-1", "running 成员置顶");
    assert.equal(snapA.members[0].stepCount, 9, "running AGY 成员合并实时 stepCount");
    assert.match(snapA.members[0].lastActivity, /正在读代码/);
    assert.equal(snapA.members[1].sessionId, "dsh-done-1", "保留同主对话前波已结算 DSH 成员");
    assert.doesNotMatch(snapA.members[1].lastActivity, /secret_xyz_value/);
    assert.doesNotMatch(snapA.members[1].lastReplyPreview, /top_secret_abc/);

    // ETag 命中直接返回 unchanged: true
    const snapA2 = await apiMembers({ conversationId: "lead-conv-A", etag: snapA.etag });
    assert.equal(snapA2.unchanged, true);
    assert.equal(snapA2.members, undefined);

    // 对话 B 绝对不会读到对话 A 的成员
    const snapB = await apiMembers({ conversationId: "lead-conv-B" });
    assert.equal(snapB.members.length, 1);
    assert.equal(snapB.members[0].sessionId, "agy-other-conv");

    // 前端 JS 并发安全检查（统一面板内只读实时观战，禁用 toggleConversation / 复制标题 / innerHTML）
    const panelJs = await fsp.readFile(path.join(panelDir, "panel.js"), "utf8");
    assert.match(panelJs, /AbortController/);
    assert.match(panelJs, /\/api\/twr\/member-stream/);
    assert.match(panelJs, /setTabTitle/);
    assert.match(panelJs, /window\.sidecar\b.*conversationId/);
    assert.match(panelJs, /window\.sidecar\b.*fetch/);
    assert.doesNotMatch(panelJs, /toggleConversation/);
    assert.doesNotMatch(panelJs, /复制标题/);
    assert.doesNotMatch(panelJs, /innerHTML/);

    await uiStarted.close();
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("2. PlatformRegistry.resolveMergedConfigRecord：DSH 优先、离线降级、损坏硬停、冲突拒绝与空档省略", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  try {
    // 2a) DSH 优先 · AGY 补充 + 空档省略兼容 runtime-v3/dsh-map.mjs
    const reg1 = new PlatformRegistry({
      defaultPlatform: "dsh",
      getAgyTiers: () => ({
        junior: [],
        senior: [{ model: "claude-opus-4", family: "claude" }],
        expert: [{ model: "gemini-2.5-pro", family: "gemini" }],
      }),
    }).register({
      id: "dsh",
      readPlatformTiers: async () => ({
        platform: "dsh",
        profile: "desktop",
        tiers: {
          senior: [{ provider: "dsh-p", model: "dsh-senior", effort: "high" }],
        },
      }),
    });

    const merged = await reg1.resolveMergedConfigRecord();
    assert.equal(merged.tiers.junior, undefined, "空档必须省略键而非放入 []");
    assert.equal(merged.tiers.senior[0].provider, "dsh-p", "DSH 必须排在 AGY 前");
    assert.equal(merged.tiers.senior[1].provider, "agy");
    assert.equal(merged.tiers.senior[1].model, "claude-opus-4");
    assert.equal(merged.tiers.expert[0].provider, "agy");
    const validated = validateTierSettings(reg1.toRuntimeConfigSnapshot(merged).tiers);
    assert.equal(validated.tiers.junior.source, "unresolved");
    assert.equal(validated.tiers.senior.provider, "dsh-p");
    assert.equal(validated.tiers.expert.provider, "agy");

    // 2b) DSH_OFFLINE 时降级合并 AGY
    const regOffline = new PlatformRegistry({
      defaultPlatform: "dsh",
      getAgyTiers: () => ({ senior: [{ model: "claude-sonnet-4" }] }),
    }).register({
      id: "dsh",
      readPlatformTiers: async () => {
        const e = new Error("offline");
        e.code = "DSH_OFFLINE";
        throw e;
      },
    });
    const offMerged = await regOffline.resolveMergedConfigRecord();
    assert.equal(offMerged.tiers.senior[0].provider, "agy");
    assert.equal(offMerged.warning?.code, "DSH_OFFLINE");

    // 2c) DSH_CONFIG_CORRUPT 必须硬报错，绝不降级
    const regCorrupt = new PlatformRegistry({
      defaultPlatform: "dsh",
      getAgyTiers: () => ({ senior: [{ model: "claude-sonnet-4" }] }),
    }).register({
      id: "dsh",
      readPlatformTiers: async () => {
        const e = new Error("corrupt json");
        e.code = "DSH_CONFIG_CORRUPT";
        throw e;
      },
    });
    await assert.rejects(regCorrupt.resolveMergedConfigRecord(), (e) => e.code === "DSH_CONFIG_CORRUPT");

    // 2d) DSH 使用保留字 provider === "agy" 时报 PROVIDER_NAME_CONFLICT
    const regConflict = new PlatformRegistry({
      defaultPlatform: "dsh",
      getAgyTiers: () => ({}),
    }).register({
      id: "dsh",
      readPlatformTiers: async () => ({
        platform: "dsh",
        profile: "desktop",
        tiers: { junior: { provider: "agy", model: "conflict-m" } },
      }),
    });
    await assert.rejects(regConflict.resolveMergedConfigRecord(), (e) => e.code === "PROVIDER_NAME_CONFLICT");
  } finally {
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("3. 方向 B tw-dispatch 复用 ExecutionEngine：AGY 成员派发、双条件防早判、promptDigest/effort 拦截与跨波同屏", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-step3-twr-"));
  const projectRoot = await makeProject();
  const runtimeEnv = {
    ...process.env,
    HOME: TEST_HOME,
    TWR_SESSION_OWNERS_PATH: path.join(tmpDir, "session-owners.json"),
    TWR_PANEL_SESSIONS_PATH: path.join(tmpDir, "panel-sessions.json"),
    TWR_MEMBER_CONVS_PATH: path.join(tmpDir, "member-convs.json"),
    TWR_DIRECT_INFLIGHT_PATH: path.join(tmpDir, "direct-inflight.json"),
    TWR_DIRECT_RESULTS_DIR: path.join(tmpDir, "direct-results"),
    TWR_DIRECT_CALL_BIND_PATH: path.join(tmpDir, "direct-call-bind.json"),
  };

  let agyRunState = "RUN_STATE_IDLE";
  let agyAssistantCount = 0;
  let agyStepCount = 1;
  let agyLastReply = "";
  const settledEvents = [];

  const dshMock = startMockDshServer({
    tiers: {
      senior: { provider: "dsh-p", model: "dsh-senior" },
      expert: { provider: "dsh-p", model: "dsh-expert" },
    },
  });
  const dshPlatform = new DshAcpPlatform({ connectStream: async () => dshMock.clientStream, checkTwBinary: async () => {} });
  const agyPlatform = new AgyConversationPlatform({
    sidecarClient: createMockAgyRpcClient({
      "agy/list_models": async () => ({ models: [{ id: "claude-opus-4", family: "claude" }], fetchedAt: Date.now(), cached: false }),
      "agy/create_session": async ({ model, title }) => ({
        sessionId: "agy-twr-1",
        projectId: "proj-1",
        archived: false, // 归档失败容错验证
        model,
        title,
      }),
      "agy/session_status": async () => ({
        exists: true,
        sessionId: "agy-twr-1",
        runState: agyRunState,
        running: agyRunState === "RUN_STATE_RUNNING",
        stepCount: agyStepCount,
        assistantCount: agyAssistantCount,
        lastActivity: agyRunState === "RUN_STATE_RUNNING" ? "分析中" : "已回复",
        lastReplyPreview: agyLastReply,
        lastReplyFull: agyLastReply,
      }),
    }),
  });

  const agyTiers = {
    junior: [{ model: "claude-opus-4", family: "claude" }],
    senior: [],
    expert: [],
  };
  const registry = new PlatformRegistry({ defaultPlatform: "dsh", getAgyTiers: () => agyTiers })
    .register(dshPlatform)
    .register(agyPlatform);
  const executionEngine = createExecutionEngine({
    dshPlatform,
    agyPlatform,
    agyPollInitialMs: 25,
    agyPollBackoffMs: 40,
    agyNotStartedTimeoutMs: 5000,
    env: runtimeEnv,
  });
  const dispatcher = createDispatcher({
    registry,
    executionEngine,
    inflightIndexPath: path.join(tmpDir, "mcp-inflight.json"),
    convMapPath: path.join(tmpDir, "agy-conv-map.json"),
    env: runtimeEnv,
    notifier: { notify: async (e) => settledEvents.push(e) },
  });

  try {
    // 3a) DSH 无 junior，AGY 补充 junior；让 owner 用 junior（即 agy/claude-opus-4）
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveMergedConfigRecord());
    assert.equal(snap.tiers.junior[0].provider, "agy");

    await openConfirmedTask(projectRoot, "agy-owner-task", snap, {
      rolesArgs: ["--set", "owner=agy/claude-opus-4"],
    });

    // 3b) 通过 tw-dispatch 正常派发 AGY 成员
    const d1 = await dispatchFirstWave(dispatcher, {
      task: "agy-owner-task",
      projectRoot,
      conversationId: "lead-conv-twr",
    });
    assert.equal(d1.ok, true, JSON.stringify(d1));
    assert.equal(d1.dispatched[0].platform, "agy");
    assert.equal(d1.dispatched[0].sessionId, "agy-twr-1");

    // 面板与防串台锁登记生效
    const panelsWhileRunning = await readPanelSessions({ leadConversationId: "lead-conv-twr", env: runtimeEnv });
    assert.equal(panelsWhileRunning.length, 1);
    assert.equal(panelsWhileRunning[0].mode, "twr");
    assert.equal(panelsWhileRunning[0].task, "agy-owner-task");
    assert.equal(panelsWhileRunning[0].status, "running");
    const ownerRec = await getSessionOwner("agy-twr-1", { env: runtimeEnv });
    assert.equal(ownerRec?.leadConversationId, "lead-conv-twr");

    // tw-progress 能查到运行中 AGY 成员
    const prog1 = await dispatcher.runProgress({ task: "agy-owner-task", projectRoot });
    assert.equal(prog1.ok, true);
    assert.equal(prog1.members[0].platform, "agy");

    // 3c) 防早判：初始 RUN_STATE_IDLE 但 assistantCount=0，等待 90ms 不应误结算
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(settledEvents.length, 0, "IDLE 但无新增回复绝不可早判结算");

    // 进入 RUNNING 后恢复 IDLE 且出现助手回复，应正式结算并保留跨波面板记录
    agyRunState = "RUN_STATE_RUNNING";
    agyStepCount = 3;
    await new Promise((r) => setTimeout(r, 40));
    agyRunState = "RUN_STATE_IDLE";
    agyAssistantCount = 1;
    agyStepCount = 4;
    agyLastReply = "代码审查意见已完成";

    for (let i = 0; i < 40 && settledEvents.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(settledEvents.length, 1);
    assert.equal(settledEvents[0].event, "wave-settled");
    assert.equal(settledEvents[0].results[0].sessionId, "agy-twr-1");

    const panelsAfterDone = await readPanelSessions({ leadConversationId: "lead-conv-twr", env: runtimeEnv });
    assert.equal(panelsAfterDone[0].status, "done", "已结算记录必须保留在 panel-sessions 实现跨波同屏");
    assert.match(panelsAfterDone[0].lastReplyPreview, /代码审查意见已完成/);

    // 3d) 验证 AGY 成员在 TWR 中若带 effort 必须报 AGY_EFFORT_UNSUPPORTED
    await openConfirmedTask(projectRoot, "agy-effort-task", {
      ...snap,
      tiers: {
        ...snap.tiers,
        junior: [{ provider: "agy", model: "claude-opus-4", effort: "high" }],
      },
    });
    const badEffortRes = await dispatchFirstWave(dispatcher, {
      task: "agy-effort-task",
      projectRoot,
      conversationId: "lead-conv-twr",
    });
    assert.equal(badEffortRes.ok, false);
    assert.equal(badEffortRes.dispatched[0].code, "AGY_EFFORT_UNSUPPORTED");
  } finally {
    dispatcher.close();
    executionEngine.close();
    dshPlatform.close();
    dshMock.serverStream.destroy();
    await fsp.rm(projectRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("4. 方向 B AGY_SEND_UNKNOWN 留痕对账、重启恢复 AGY 续挂与 PROMPT_DIGEST_MISMATCH / 跨对话隔离负例", async () => {
  const prevEnv = process.env.TW_DSH_CONFIG;
  delete process.env.TW_DSH_CONFIG;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-step3-rec-"));
  const projectRoot = await makeProject();
  const inflightIndexPath = path.join(tmpDir, "mcp-inflight.json");
  const runtimeEnv = {
    ...process.env,
    HOME: TEST_HOME,
    TWR_SESSION_OWNERS_PATH: path.join(tmpDir, "session-owners.json"),
    TWR_PANEL_SESSIONS_PATH: path.join(tmpDir, "panel-sessions.json"),
    TWR_MEMBER_CONVS_PATH: path.join(tmpDir, "member-convs.json"),
    TWR_DIRECT_INFLIGHT_PATH: path.join(tmpDir, "direct-inflight.json"),
    TWR_DIRECT_RESULTS_DIR: path.join(tmpDir, "direct-results"),
    TWR_DIRECT_CALL_BIND_PATH: path.join(tmpDir, "direct-call-bind.json"),
  };

  let agyRunState = "RUN_STATE_IDLE";
  let agyAssistantCount = 0;
  let sendTurnMode = "ok";
  let createSessionCalls = 0;

  const dshMock = startMockDshServer({
    tiers: {
      senior: { provider: "dsh-p", model: "dsh-senior" },
    },
  });
  const dshPlatform = new DshAcpPlatform({
    connectStream: async () => dshMock.clientStream,
    controlTimeoutMs: 150,
    checkTwBinary: async () => {},
  });
  const agyPlatform = new AgyConversationPlatform({
    sidecarClient: createMockAgyRpcClient({
      "agy/list_models": async () => ({ models: [{ id: "gemini-2.5-pro", family: "gemini" }], fetchedAt: Date.now(), cached: false }),
      "agy/create_session": async () => {
        createSessionCalls += 1;
        return { sessionId: "agy-rec-1", projectId: "proj-rec", archived: true };
      },
      "agy/send_turn": async () => {
        if (sendTurnMode === "unknown") {
          const e = new Error("send timeout unknown");
          e.code = "AGY_SEND_UNKNOWN";
          throw e;
        }
        return { sessionId: "agy-rec-1", archived: true };
      },
      "agy/session_status": async () => ({
        exists: true,
        sessionId: "agy-rec-1",
        runState: agyRunState,
        running: agyRunState === "RUN_STATE_RUNNING",
        stepCount: 3,
        assistantCount: agyAssistantCount,
        lastActivity: "对账中",
        lastReplyPreview: "续派回复完成",
      }),
    }),
  });

  const registry = new PlatformRegistry({
    defaultPlatform: "dsh",
    getAgyTiers: () => ({ junior: [{ model: "gemini-2.5-pro", family: "gemini" }] }),
  })
    .register(dshPlatform)
    .register(agyPlatform);

  const engine1 = createExecutionEngine({
    dshPlatform,
    agyPlatform,
    agyPollInitialMs: 25,
    agyPollBackoffMs: 40,
    env: runtimeEnv,
  });
  const disp1 = createDispatcher({
    registry,
    executionEngine: engine1,
    inflightIndexPath,
    env: runtimeEnv,
  });

  try {
    const snap = registry.toRuntimeConfigSnapshot(await registry.resolveMergedConfigRecord());
    await openConfirmedTask(projectRoot, "rec-agy", snap);

    // 首派启动后不等待，模拟 MCP 进程重启（销毁旧 engine1 与 disp1）
    const first = await dispatchFirstWave(disp1, { task: "rec-agy", projectRoot, conversationId: "lead-conv-rec" });
    assert.equal(first.ok, true, JSON.stringify(first));
    const savedBeforeRestart = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(savedBeforeRestart[0].platform, "agy");
    assert.equal(savedBeforeRestart[0].sendState, "sent");

    disp1.close();
    engine1.close();

    // 模拟重启恢复：reconcileInterruptedOnStartup 对 AGY 仍运行中成员自动续挂对账
    agyRunState = "RUN_STATE_RUNNING";
    const settledAfterRestart = [];
    const engine2 = createExecutionEngine({
      dshPlatform,
      agyPlatform,
      agyPollInitialMs: 25,
      agyPollBackoffMs: 40,
      env: runtimeEnv,
    });
    const disp2 = createDispatcher({
      registry,
      executionEngine: engine2,
      inflightIndexPath,
      env: runtimeEnv,
      notifier: { notify: async (e) => settledAfterRestart.push(e) },
    });

    await disp2.reconcileInterruptedOnStartup();
    // 验证尚未发出 mcp-restarted-interrupted，而是挂载轮询等待完成
    assert.equal(settledAfterRestart.length, 0);
    agyRunState = "RUN_STATE_IDLE";
    agyAssistantCount = 1;
    for (let i = 0; i < 40 && settledAfterRestart.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(settledAfterRestart.length, 1);
    assert.equal(settledAfterRestart[0].event, "wave-settled");

    // 测试跨主对话拒绝 & 未知归属拒绝
    await assert.rejects(
      engine2.followupSession({ sessionId: "agy-rec-1", prompt: "越权续聊", leadConversationId: "other-lead" }),
      (e) => e.code === "SESSION_OWNERSHIP_MISMATCH",
    );
    await assert.rejects(
      engine2.queryStatus({ sessionId: "unknown-session-id", leadConversationId: "lead-conv-rec" }),
      (e) => e.code === "SESSION_OWNER_UNKNOWN",
    );

    // 测试 AGY_SEND_UNKNOWN 续派保留 mcp-inflight.json + 挂载轮询对账
    sendTurnMode = "unknown";
    agyRunState = "RUN_STATE_IDLE";
    agyAssistantCount = 1;
    await assert.rejects(
      engine2.dispatchMemberTurn({
        platform: "agy",
        mode: "followup",
        cwd: projectRoot,
        sessionId: "agy-rec-1",
        modelRef: { provider: "agy", modelName: "gemini-2.5-pro" },
        title: "续派测试",
        prompt: "请再核查一遍",
        leadConversationId: "lead-conv-rec",
        meta: { task: "rec-agy", waveId: "wv2", role: "owner", key: "d2-1" },
        onSessionBound: async (sid, boundMeta) => {
          await fsp.writeFile(
            inflightIndexPath,
            JSON.stringify([{ projectRoot, task: "rec-agy", waveId: "wv2", key: "d2-1", sessionId: sid, platform: "agy", sendState: boundMeta.sendState }]),
          );
        },
        onSettled: async (outcome) => {
          settledAfterRestart.push({ event: "unknown-reconciled", outcome });
        },
      }),
      (e) => e.code === "AGY_SEND_UNKNOWN",
    );

    const savedAfterUnknown = JSON.parse(await fsp.readFile(inflightIndexPath, "utf8"));
    assert.equal(savedAfterUnknown[0].sendState, "AGY_SEND_UNKNOWN", "发送未知时必须留痕不能静默清理");

    // 轮询器应当已自动挂载并在新增回复后结算
    agyAssistantCount = 2;
    for (let i = 0; i < 40 && settledAfterRestart.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(settledAfterRestart[1]?.event, "unknown-reconciled");
    assert.equal(settledAfterRestart[1]?.outcome?.stopReason, "end_turn");

    // 测试控制 RPC 短超时(150ms)下，DSH session/prompt 长耗时(320ms)不被误杀
    let promptResolved = false;
    const dshLongMock = startMockDshServer({
      onPrompt: async () => {
        await new Promise((r) => setTimeout(r, 320));
        promptResolved = true;
        return { stopReason: "end_turn" };
      },
    });
    const longDsh = new DshAcpPlatform({
      connectStream: async () => dshLongMock.clientStream,
      controlTimeoutMs: 150,
      checkTwBinary: async () => {},
    });
    let settledOutcome = null;
    await longDsh.launchOrResume({
      mode: "new",
      cwd: projectRoot,
      modelRef: { provider: "dsh-p", modelName: "dsh-junior" },
      title: "长耗时测试",
      prompt: "run",
      onSettled: (out) => { settledOutcome = out; },
    });
    for (let i = 0; i < 40 && !settledOutcome; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(promptResolved, true);
    assert.equal(settledOutcome?.stopReason, "end_turn", "session/prompt 长耗时绝不能被 150ms 控制超时误杀");

    longDsh.close();
    dshLongMock.serverStream.destroy();

    // 测试冻结正文篡改被 PROMPT_DIGEST_MISMATCH 拒发且零新建成员会话
    await openConfirmedTask(projectRoot, "tamper-task", snap);
    const createCallsBeforeTamper = createSessionCalls;
    const tamperDispRunner = createDispatcher({
      registry,
      executionEngine: engine2,
      inflightIndexPath,
      env: runtimeEnv,
      readDispatchRecordFn: async (root, tName, key) => {
        const rec = await readTerminalDispatchRecord(root, tName, key);
        return { ...rec, delivery: `${rec.delivery}\n[TAMPERED]` };
      },
    });
    const tamperDisp = await dispatchFirstWave(tamperDispRunner, {
      task: "tamper-task",
      projectRoot,
      conversationId: "lead-conv-rec",
    });
    assert.equal(tamperDisp.ok, false);
    assert.equal(tamperDisp.dispatched[0].code, "PROMPT_DIGEST_MISMATCH");
    assert.equal(createSessionCalls, createCallsBeforeTamper, "摘要篡改必须拒绝派发，不得新建成员会话");

    tamperDispRunner.close();
    disp2.close();
    engine2.close();
  } finally {
    dshPlatform.close();
    dshMock.serverStream.destroy();
    await fsp.rm(projectRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
    if (prevEnv !== undefined) process.env.TW_DSH_CONFIG = prevEnv;
  }
});

test("5. 统一只读实时观战流：DSH session/update 脱敏落盘合并与 AGY transcript/full 解析及权限隔离", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-step3-stream-"));
  const panelSessionsPath = path.join(tmpDir, "panel-sessions.json");
  const streamsDir = path.join(tmpDir, "streams");
  const appDataDir = path.join(tmpDir, "appdata");
  const testEnv = { ...process.env, HOME: TEST_HOME, TWR_STREAMS_DIR: streamsDir };

  try {
    await fsp.writeFile(
      panelSessionsPath,
      JSON.stringify({
        schemaVersion: 1,
        sessions: {
          "dsh-stream-1": {
            sessionId: "dsh-stream-1",
            leadConversationId: "lead-conv-1",
            platform: "dsh",
            mode: "twr",
            model: "dsh-p/dsh-senior",
            title: "DSH 实时成员",
            status: "running",
          },
          "agy-stream-1": {
            sessionId: "agy-stream-1",
            leadConversationId: "lead-conv-1",
            platform: "agy",
            mode: "direct",
            model: "claude-opus-4",
            title: "AGY 实时成员",
            status: "done",
          },
        },
      }),
    );

    // 5a) 通过 AcpClient 接收真实 DSH session/update 5 类事件并落盘脱敏流
    const { client, server } = createDuplexPair();
    const acp = new AcpClient(client);
    const streamWrites = [];
    let settledOut = null;

    server.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      for (const line of text.split("\n").filter(Boolean)) {
        const msg = JSON.parse(line);
        if (msg.method === "session/prompt") {
          const sid = msg.params.sessionId;
          const push = (update) =>
            server.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: sid, update } }) + "\n");
          push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "先分析" } });
          push({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "问题 token=secret_thought" } });
          push({ sessionUpdate: "tool_call", toolCallId: "c1", title: "read_file", status: "in_progress", rawInput: { path: "a.mjs" } });
          push({ sessionUpdate: "tool_call_update", toolCallId: "c1", status: "completed", content: [{ type: "content", content: { type: "text", text: "文件内容 Bearer secret_tool" } }] });
          push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "第一段\n" } });
          push({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "第二段" } });
          push({ sessionUpdate: "usage_update", used: 3200, size: 128000 });
          setTimeout(() => {
            server.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\n");
          }, 25);
        }
      }
    });

    await appendMemberStreamEvent({ sessionId: "dsh-stream-1", event: { kind: "prompt", text: "请分析 Bearer top_secret_prompt" }, env: testEnv });
    acp.startTurn("dsh-stream-1", "请分析", {
      onProgress: ({ event }) => {
        if (event) {
          streamWrites.push(appendMemberStreamEvent({ sessionId: "dsh-stream-1", event, env: testEnv }));
        }
      },
      onSettled: (out) => {
        settledOut = out;
        streamWrites.push(appendMemberStreamEvent({ sessionId: "dsh-stream-1", event: { kind: "status", status: "done" }, env: testEnv }));
      },
    });
    for (let i = 0; i < 40 && !settledOut; i++) await new Promise((r) => setTimeout(r, 15));
    await Promise.all(streamWrites);
    acp.close();
    server.destroy();

    const streamHandler = createMemberStreamApiHandler({ panelSessionsPath, streamsDir, appDataDir, env: testEnv });
    const dshRes = await streamHandler({ conversationId: "lead-conv-1", sessionId: "dsh-stream-1" });
    assert.equal(dshRes.ok, true);
    assert.equal(dshRes.usage?.used, 3200);
    assert.equal(dshRes.usage?.size, 128000);
    const kinds = dshRes.events.map((e) => e.kind);
    assert.deepEqual(kinds, ["prompt", "thought", "tool", "assistant", "status"]);
    assert.doesNotMatch(JSON.stringify(dshRes.events), /top_secret_prompt|secret_thought|secret_tool/);
    assert.equal(dshRes.events[1].text, "先分析问题 [REDACTED]");
    assert.equal(dshRes.events[2].status, "completed");
    assert.match(dshRes.events[2].output, /文件内容/);
    assert.equal(dshRes.events[3].text, "第一段\n第二段");

    // ETag 命中跳过重绘
    const dshCached = await streamHandler({ conversationId: "lead-conv-1", sessionId: "dsh-stream-1", etag: dshRes.etag });
    assert.equal(dshCached.unchanged, true);

    // 5b) AGY transcript.jsonl + transcript_full.jsonl 回读与 tool 配对
    const agyLogDir = path.join(appDataDir, "brain", "agy-stream-1", ".system_generated", "logs");
    await fsp.mkdir(agyLogDir, { recursive: true });
    const compactLines = [
      JSON.stringify({ source: "USER_EXPLICIT", type: "USER_INPUT", content: "检查代码", created_at: "2026-12-12T10:00:00Z" }),
      JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", thinking: "思考步骤", tool_calls: [{ name: "grep", args: { pattern: "foo" } }], input_tokens: 1500, cache_read_tokens: 800, output_tokens: 120 }),
      JSON.stringify({ source: "MODEL", type: "GENERIC", content: "命中 3 行" }),
      JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "摘要...", truncated_fields: ["content"], input_tokens: 2100, cache_read_tokens: 900, output_tokens: 300 }),
    ];
    const fullLines = [
      compactLines[0],
      compactLines[1],
      compactLines[2],
      JSON.stringify({ source: "MODEL", type: "PLANNER_RESPONSE", content: "完整正文内容\n第2行 token=secret_agy_val", input_tokens: 2100, cache_read_tokens: 900, output_tokens: 300 }),
    ];
    await fsp.writeFile(path.join(agyLogDir, "transcript.jsonl"), compactLines.join("\n") + "\n");
    await fsp.writeFile(path.join(agyLogDir, "transcript_full.jsonl"), fullLines.join("\n") + "\n");

    const agyRes = await streamHandler({ conversationId: "lead-conv-1", sessionId: "agy-stream-1" });
    assert.equal(agyRes.ok, true);
    assert.equal(agyRes.usage?.inputTokens, 2100);
    assert.deepEqual(agyRes.events.map((e) => e.kind), ["prompt", "thought", "tool", "assistant"]);
    assert.equal(agyRes.events[2].output, "命中 3 行");
    assert.match(agyRes.events[3].text, /完整正文内容\n第2行/);
    assert.doesNotMatch(agyRes.events[3].text, /secret_agy_val/);

    // 5c) 跨主对话越权拒绝 & 非法路径穿越拒绝
    const forbidden = await streamHandler({ conversationId: "lead-conv-OTHER", sessionId: "dsh-stream-1" });
    assert.equal(forbidden.ok, false);
    assert.equal(forbidden.code, "FORBIDDEN");

    const badSid = await streamHandler({ conversationId: "lead-conv-1", sessionId: "../secret" });
    assert.equal(badSid.ok, false);
    assert.equal(badSid.code, "INVALID_PARAMS");
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test.after(async () => {
  await fsp.rm(TEST_HOME, { recursive: true, force: true });
});
