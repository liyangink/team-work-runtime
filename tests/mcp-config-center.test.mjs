import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import test from "node:test";

// 隔离测试用户目录
const TEST_HOME = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-cfg-home-"));
process.env.HOME = TEST_HOME;

import { attachRpcConnection, createWakeLogger } from "../agy/sidecars/twr-wakeup/index.mjs";
import { CONFIG_APP_MIME, CONFIG_APP_URI, createAppUiHandlers } from "../mcp/app-ui.mjs";
import { createConfigStore, validateLogDir } from "../mcp/config-store.mjs";
import { createDispatcher } from "../mcp/dispatcher.mjs";
import { createExecutionEngine } from "../mcp/execution-engine.mjs";
import { createMcpLogger } from "../mcp/logger.mjs";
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

test("1. config-store 校验、logDir 白名单（含符号链接越界）、损坏保护与双写容错", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-cfg-store-"));
  const pluginData = path.join(tmpDir, "plugin-data");
  const forbiddenBase = path.join(process.cwd(), "unauthorized-repo-logs");
  const allowedHomeLogs = path.join(TEST_HOME, ".team-work", "custom-logs");
  const symlinkIntoRepo = path.join(TEST_HOME, ".team-work", "bad-symlink-logs");
  const runtimeSettingsPath = path.join(tmpDir, "shared", "runtime-settings.json");

  await fsp.mkdir(pluginData, { recursive: true });
  await fsp.mkdir(path.join(TEST_HOME, ".team-work"), { recursive: true });
  await fsp.symlink(process.cwd(), symlinkIntoRepo);

  const testEnv = {
    HOME: TEST_HOME,
    PLUGIN_DATA: pluginData,
    TWR_RUNTIME_SETTINGS_PATH: runtimeSettingsPath,
  };

  try {
    // 1a) logDir 白名单校验
    assert.equal(validateLogDir("", { env: testEnv }), "");
    assert.equal(validateLogDir(allowedHomeLogs, { env: testEnv }), allowedHomeLogs);
    assert.equal(validateLogDir(path.join(pluginData, "logs"), { env: testEnv }), path.join(pluginData, "logs"));

    assert.throws(() => validateLogDir("relative/logs", { env: testEnv }), (e) => e.code === "CONFIG_LOG_DIR_FORBIDDEN");
    assert.throws(() => validateLogDir(`${allowedHomeLogs}/../../business-repo`, { env: testEnv }), (e) => e.code === "CONFIG_LOG_DIR_FORBIDDEN");
    assert.throws(() => validateLogDir(forbiddenBase, { env: testEnv }), (e) => e.code === "CONFIG_LOG_DIR_FORBIDDEN");
    assert.throws(() => validateLogDir(path.join(symlinkIntoRepo, "logs"), { env: testEnv }), (e) => e.code === "CONFIG_LOG_DIR_FORBIDDEN");

    // 1b) 正常保存、去重、0600 权限与禁止 effort
    const store = createConfigStore({ env: testEnv });
    assert.equal(store.getState().exists, false);
    assert.equal(store.getConfig().runtime.stallThresholdMs, 600000);

    await assert.rejects(
      store.save({
        schemaVersion: 1,
        runtime: { logLevel: "info", stallThresholdMs: 600000 },
        agyTiers: { senior: [{ model: "claude-sonnet-4", effort: "high" }] },
      }),
      (e) => e.code === "AGY_EFFORT_UNSUPPORTED",
    );

    const saved = await store.save({
      schemaVersion: 1,
      runtime: {
        dshSocketPath: "/tmp/custom-dsh.sock",
        logDir: allowedHomeLogs,
        logLevel: "debug",
        stallThresholdMs: 120000,
      },
      agyTiers: {
        junior: [{ model: "flash_lite" }, { model: "flash_lite" }],
        senior: [{ model: "claude-sonnet-4" }],
        expert: [{ model: "claude-opus-4", family: "claude" }],
      },
    });
    assert.equal(saved.ok, true);
    assert.deepEqual(saved.warnings, []);
    assert.equal(saved.config.agyTiers.junior.length, 1);
    assert.equal(saved.config.agyTiers.junior[0].family, "flash");
    assert.equal(saved.configPath, path.join(pluginData, "config.json"));

    const cfgMode = (await fsp.stat(saved.configPath)).mode & 0o777;
    assert.equal(cfgMode, 0o600);
    const rsSaved = JSON.parse(await fsp.readFile(runtimeSettingsPath, "utf8"));
    assert.equal(rsSaved.logDir, allowedHomeLogs);
    assert.equal(rsSaved.logLevel, "debug");

    // 1c) 损坏 config.json 保护（绝不静默覆盖）
    const corruptFile = path.join(tmpDir, "corrupt-config.json");
    await fsp.writeFile(corruptFile, "{bad json", "utf8");
    const corruptStore = createConfigStore({ env: testEnv, configPath: corruptFile });
    assert.equal(corruptStore.getState().corrupt?.code, "CONFIG_CORRUPT");
    await assert.rejects(
      corruptStore.save({ schemaVersion: 1, runtime: {}, agyTiers: {} }),
      (e) => e.code === "CONFIG_CORRUPT",
    );
    assert.equal(await fsp.readFile(corruptFile, "utf8"), "{bad json");
    const fixed = await corruptStore.save({ schemaVersion: 1, runtime: {}, agyTiers: {} }, { forceOverwrite: true });
    assert.equal(fixed.ok, true);

    // 1d) runtime-settings.json 双写失败不回滚主配置并返回 warnings
    const partialStore = createConfigStore({
      env: testEnv,
      configPath: path.join(tmpDir, "partial.json"),
      writeRuntimeSettingsFn: async () => { throw new Error("disk readonly"); },
    });
    const partialRes = await partialStore.save({
      schemaVersion: 1,
      runtime: { logLevel: "off" },
      agyTiers: { junior: [{ model: "gemini-2.5-flash" }] },
    });
    assert.equal(partialRes.ok, true);
    assert.equal(partialRes.warnings.length, 1);
    assert.match(partialRes.warnings[0], /runtime-settings\.json/);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("2. logger & twr-wakeup Sidecar 热生效日志开关（off/info/debug 与目录切换）", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-cfg-logs-"));
  const dirA = path.join(tmpDir, "logs-a");
  const dirB = path.join(tmpDir, "logs-b");
  const runtimeSettingsPath = path.join(tmpDir, "runtime-settings.json");

  try {
    let curCfg = { logDir: dirA, logLevel: "info" };
    const mcpLogger = createMcpLogger({ getConfig: () => curCfg });
    mcpLogger.debug("ignored-debug", { detail: "a" });
    mcpLogger.info("visible-info", { detail: "b" });
    await mcpLogger.flush();

    const logA = await fsp.readFile(path.join(dirA, "tw-mcp.jsonl"), "utf8");
    assert.doesNotMatch(logA, /ignored-debug/);
    assert.match(logA, /visible-info/);

    // 热切换目录与等级
    curCfg = { logDir: dirB, logLevel: "debug" };
    mcpLogger.debug("now-visible-debug", { detail: "c" });
    await mcpLogger.flush();
    const logB = await fsp.readFile(path.join(dirB, "tw-mcp.jsonl"), "utf8");
    assert.match(logB, /now-visible-debug/);

    // Sidecar createWakeLogger 读 runtime-settings.json 热切换
    await fsp.writeFile(runtimeSettingsPath, JSON.stringify({ logDir: dirA, logLevel: "off" }) + "\n");
    const wakeLogger = createWakeLogger({ runtimeSettingsPath });
    wakeLogger.info("muted-info");
    wakeLogger.warn("muted-warn");
    await wakeLogger.flush();
    await assert.rejects(fsp.access(path.join(dirA, "agy-wakeup.jsonl")), { code: "ENOENT" });

    // 等 mtime 变化后改写 debug + dirB
    await new Promise((r) => setTimeout(r, 25));
    await fsp.writeFile(runtimeSettingsPath, JSON.stringify({ logDir: dirB, logLevel: "debug" }) + "\n");
    wakeLogger.debug("wake-debug-hit", { ok: true });
    await wakeLogger.flush();
    const wakeLogB = await fsp.readFile(path.join(dirB, "agy-wakeup.jsonl"), "utf8");
    assert.match(wakeLogB, /wake-debug-hit/);
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test("3. MCP App 协议（resources/tools）、热生效不中断 DSH 活跃连接与只读降级模式", async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "tw-mcp-app-"));
  const pluginData = path.join(tmpDir, "plugin-data");
  await fsp.mkdir(pluginData, { recursive: true });
  const testEnv = {
    HOME: TEST_HOME,
    PLUGIN_DATA: pluginData,
    TWR_CONFIG_PATH: path.join(pluginData, "config.json"),
    TWR_RUNTIME_SETTINGS_PATH: path.join(tmpDir, "runtime-settings.json"),
  };

  let mcpSrv = null;
  let mcpSrvRo = null;
  let executionEngine = null;
  let dispatcher = null;
  let dshPlatform = null;

  try {
    const configStore = createConfigStore({ env: testEnv });

    // Mock 活跃 DSH 连接：保存新 dshSocketPath 时不得关闭此活跃连接
    const { client: dshClientStream, server: dshServerStream } = createDuplexPair();
    const dec = new StringDecoder("utf8");
    let dshBuf = "";
    let promptSettler = null;
    dshServerStream.on("data", (chunk) => {
      dshBuf += typeof chunk === "string" ? chunk : dec.write(chunk);
      let nl;
      while ((nl = dshBuf.indexOf("\n")) !== -1) {
        const msg = JSON.parse(dshBuf.slice(0, nl).trim());
        dshBuf = dshBuf.slice(nl + 1);
        if (msg.method === "dsh/configure_connection" || msg.method === "initialize" || msg.method === "session/set_config_option" || msg.method === "dsh/session_rename") {
          dshServerStream.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { ok: true } }) + "\n");
        } else if (msg.method === "dsh/get_plugin_config") {
          dshServerStream.write(JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { found: true, profile: "desktop", value: { tiers: { senior: { provider: "dsh-p", model: "dsh-senior" } } } },
          }) + "\n");
        } else if (msg.method === "session/new") {
          dshServerStream.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "dsh-active-1" } }) + "\n");
        } else if (msg.method === "session/prompt") {
          promptSettler = () => dshServerStream.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }) + "\n");
        }
      }
    });

    dshPlatform = new DshAcpPlatform({
      connectStream: async () => dshClientStream,
      resolveSocketCandidates: configStore.resolveSocketCandidates,
      checkTwBinary: async () => {},
    });

    const listModelsForceCalls = [];
    const agyPlatform = new AgyConversationPlatform({
      sidecarClient: createSidecarRpcClient({
        connectFn: async () => {
          const { client, server } = createDuplexPair();
          attachRpcConnection({
            socket: server,
            handlers: {
              "agy/list_models": async (params) => {
                listModelsForceCalls.push(Boolean(params?.force));
                return {
                  models: [{ id: "claude-opus-4", family: "claude" }, { id: "gemini-2.5-pro", family: "gemini" }],
                  fetchedAt: Date.now(),
                  cached: false,
                };
              },
            },
          });
          return client;
        },
      }),
    });

    const logger = createMcpLogger({ getConfig: configStore.getLogConfig });
    const registry = new PlatformRegistry({ defaultPlatform: "dsh" }).register(dshPlatform).register(agyPlatform);
    dispatcher = createDispatcher({ registry, logger, inflightIndexPath: path.join(tmpDir, "twr-inflight.json") });
    executionEngine = createExecutionEngine({
      dshPlatform,
      agyPlatform,
      getAgyTiers: configStore.getAgyTiers,
      getStallMs: configStore.getStallMs,
      logger,
      env: testEnv,
    });
    const appUi = createAppUiHandlers({ configStore, executionEngine, env: testEnv });

    const c2s = new PassThrough();
    const s2c = new PassThrough();
    mcpSrv = createMcpServer({ input: c2s, output: s2c, dispatcher, executionEngine, appUi, env: testEnv, version: "1.1.7", logger });
    const mcpCli = createMcpClient(c2s, s2c);

    // 3a) initialize 声明 resources 能力，resources/list 与 resources/read（含 -32002）
    const init = await mcpCli.request("initialize", { protocolVersion: "2024-11-05" });
    assert.deepEqual(init.capabilities.resources, { listChanged: false });

    const resList = await mcpCli.request("resources/list", {});
    assert.equal(resList.resources.length, 1);
    assert.equal(resList.resources[0].uri, CONFIG_APP_URI);
    assert.equal(resList.resources[0].mimeType, CONFIG_APP_MIME);

    const resRead = await mcpCli.request("resources/read", { uri: CONFIG_APP_URI });
    assert.equal(resRead.contents[0].mimeType, CONFIG_APP_MIME);
    assert.match(resRead.contents[0].text, /ui\/initialize/);
    assert.match(resRead.contents[0].text, /picker-provider/);
    assert.match(resRead.contents[0].text, /picker-model/);
    assert.match(resRead.contents[0].text, /picker-effort/);
    assert.match(resRead.contents[0].text, /dsh-readonly-container/);
    assert.match(resRead.contents[0].text, /merged-preview-container/);
    assert.doesNotMatch(resRead.contents[0].text, /手动输入精确/);
    assert.doesNotMatch(resRead.contents[0].text, /id="ro-preview"/);

    await assert.rejects(
      mcpCli.request("resources/read", { uri: "ui://twr/not-exists.html" }),
      (e) => e.code === -32002,
    );

    // 3b) tools/list 元数据检查（含整服工具上限 <= 10 与 tw-app-get-state refreshAgy 校验）
    const listed = await mcpCli.request("tools/list", {});
    assert.equal(listed.tools.length, 10, "单 MCP Server 工具数应保持 <= 10");
    assert.equal(listed.tools.some((t) => t.name === "tw-app-refresh-agy-models"), false);
    const openDef = listed.tools.find((t) => t.name === "tw-config-open");
    const getStateDef = listed.tools.find((t) => t.name === "tw-app-get-state");
    const saveDef = listed.tools.find((t) => t.name === "tw-app-save-config");
    assert.equal(openDef._meta.ui.resourceUri, CONFIG_APP_URI);
    assert.deepEqual(openDef._meta["com.google.antigravity/ui"].entrypoints, [{ type: "global", title: "TWR 配置" }]);
    assert.equal(getStateDef.inputSchema?.properties?.refreshAgy?.type, "boolean");
    assert.deepEqual(getStateDef._meta.ui.visibility, ["app"]);
    assert.deepEqual(saveDef._meta.ui.visibility, ["app"]);

    const refreshRes = await mcpCli.request("tools/call", {
      name: "tw-app-get-state",
      arguments: { refreshAgy: true },
    });
    assert.equal(refreshRes.structuredContent.ok, true);
    assert.equal(listModelsForceCalls.at(-1), true, "tw-app-get-state({ refreshAgy: true }) 必须透传 force: true 到 agy/list_models");

    await assert.rejects(
      mcpCli.request("tools/call", { name: "tw-app-get-state", arguments: { refreshAgy: "yes" } }),
      (e) => e.code === -32602,
    );

    // 3c) 启动一个阻塞中 DSH 回合
    const activeTurnPromise = new Promise((resolve) => {
      void dshPlatform.launchOrResume({
        mode: "new",
        cwd: tmpDir,
        modelRef: { provider: "dsh-p", modelName: "dsh-senior" },
        title: "活跃回合",
        prompt: "run",
        onSettled: resolve,
      });
    });
    for (let i = 0; i < 30 && !promptSettler; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(promptSettler);

    // 3d) 通过 MCP App 工具保存配置（修改 dshSocketPath + agyTiers）
    const saveRes = await mcpCli.request("tools/call", {
      name: "tw-app-save-config",
      arguments: {
        config: {
          schemaVersion: 1,
          runtime: {
            dshSocketPath: "/tmp/new-dsh.sock",
            logDir: path.join(pluginData, "app-logs"),
            logLevel: "debug",
            stallThresholdMs: 180000,
          },
          agyTiers: {
            senior: [{ model: "claude-opus-4" }],
            expert: [{ model: "gemini-2.5-pro" }],
          },
        },
      },
    });
    assert.equal(saveRes.structuredContent.saved, true);
    assert.equal(saveRes.structuredContent.mergedTiers.senior[0].provider, "dsh-p", "DSH 必须优先于 AGY");
    assert.equal(saveRes.structuredContent.mergedTiers.senior[1].provider, "agy");
    assert.equal(saveRes.structuredContent.mergedTiers.expert[0].model, "gemini-2.5-pro");

    // 活跃 DSH 连接不得断开，且原回合能正常收官
    assert.equal(dshClientStream.destroyed, false);
    promptSettler();
    const settled = await activeTurnPromise;
    assert.equal(settled.stopReason, "end_turn");

    // agent-models 热反映最新配置
    const modelsAfter = await mcpCli.request("tools/call", { name: "agent-models", arguments: {} });
    assert.equal(modelsAfter.structuredContent.agy.configuredTiers.expert[0].model, "gemini-2.5-pro");
    assert.equal(configStore.resolveSocketCandidates()[0], "/tmp/new-dsh.sock");

    // 3e) 非 AGY 降级只读模式（TWR_DISABLE_APP_WRITE_TOOLS=1）
    const roEnv = { ...testEnv, TWR_DISABLE_APP_WRITE_TOOLS: "1" };
    const roAppUi = createAppUiHandlers({ configStore, executionEngine, env: roEnv });
    const c2sRo = new PassThrough();
    const s2cRo = new PassThrough();
    mcpSrvRo = createMcpServer({ input: c2sRo, output: s2cRo, dispatcher, executionEngine, appUi: roAppUi, env: roEnv, version: "1.1.7", logger });
    const roCli = createMcpClient(c2sRo, s2cRo);

    const roList = await roCli.request("tools/list", {});
    assert.equal(roList.tools.some((t) => t.name === "tw-app-save-config"), false);
    const roSaveAttempt = await roCli.request("tools/call", {
      name: "tw-app-save-config",
      arguments: { config: { schemaVersion: 1, runtime: {}, agyTiers: {} } },
    });
    assert.equal(roSaveAttempt.isError, true);
    assert.equal(roSaveAttempt.structuredContent.code, "APP_WRITE_DISABLED");
    await logger.flush();
  } finally {
    executionEngine?.close();
    dispatcher?.close();
    dshPlatform?.close();
    await mcpSrv?.close().catch(() => {});
    await mcpSrvRo?.close().catch(() => {});
    await fsp.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

test.after(async () => {
  await fsp.rm(TEST_HOME, { recursive: true, force: true });
});
