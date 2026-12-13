#!/usr/bin/env node
// tw-mcp — team-work-runtime 标准 Stdio MCP Server 入口。
import fs from "node:fs";
import { createAppUiHandlers } from "../mcp/app-ui.mjs";
import { createConfigStore } from "../mcp/config-store.mjs";
import { createDispatcher } from "../mcp/dispatcher.mjs";
import { createExecutionEngine } from "../mcp/execution-engine.mjs";
import { createMcpLogger } from "../mcp/logger.mjs";
import { createWakeNotifier } from "../mcp/notifier.mjs";
import { AgyConversationPlatform } from "../mcp/platforms/agy-conversation.mjs";
import { DshAcpPlatform } from "../mcp/platforms/dsh-acp.mjs";
import { PlatformRegistry } from "../mcp/platforms/registry.mjs";
import { createMcpServer } from "../mcp/server.mjs";
import { createSidecarRpcClient } from "../mcp/sidecar-client.mjs";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const configStore = createConfigStore({ env: process.env });
const logger = createMcpLogger({ getConfig: configStore.getLogConfig });
const notifier = createWakeNotifier({ logger });
const dshPlatform = new DshAcpPlatform({
  expectedVersion: pkg.version,
  resolveSocketCandidates: configStore.resolveSocketCandidates,
  logger,
});
const sidecarClient = createSidecarRpcClient({ logger });
const agyPlatform = new AgyConversationPlatform({ sidecarClient, logger });
const registry = new PlatformRegistry({
  defaultPlatform: "dsh",
  getAgyTiers: configStore.getAgyTiers,
})
  .register(dshPlatform)
  .register(agyPlatform);
const executionEngine = createExecutionEngine({
  dshPlatform,
  agyPlatform,
  notifier,
  getAgyTiers: configStore.getAgyTiers,
  getStallMs: configStore.getStallMs,
  logger,
});
const appUi = createAppUiHandlers({ configStore, executionEngine, env: process.env });
const dispatcher = createDispatcher({
  registry,
  executionEngine,
  getStallMs: configStore.getStallMs,
  logger,
  notifier,
});

const server = createMcpServer({
  input: process.stdin,
  output: process.stdout,
  dispatcher,
  executionEngine,
  appUi,
  version: pkg.version,
  logger,
});

// 重启自举对账与配置快照同步（异步执行不阻塞 stdio 初始化）
void configStore.init().catch(() => {});
void dispatcher.reconcileInterruptedOnStartup().catch(() => {});
void executionEngine.reconcileDirectInflightOnStartup().catch(() => {});

let shuttingDown = null;
const shutdown = () => {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    // 先置 dispatcher/executionEngine 为 closing 态再断连平台，防止挂起的回调误写状态
    executionEngine.close();
    dispatcher.close();
    dshPlatform.close();
    await server.close();
    await logger.flush();
  })();
  return shuttingDown;
};

process.stdin.once("end", () => {
  void shutdown().finally(() => process.exit(0));
});
process.stdin.once("close", () => {
  void shutdown().finally(() => process.exit(0));
});
process.on("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
