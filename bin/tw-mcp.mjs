#!/usr/bin/env node
// tw-mcp — team-work-runtime 标准 Stdio MCP Server 入口。
import fs from "node:fs";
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
const logger = createMcpLogger();
const notifier = createWakeNotifier({ logger });
const dshPlatform = new DshAcpPlatform({ expectedVersion: pkg.version, logger });
const sidecarClient = createSidecarRpcClient({ logger });
const agyPlatform = new AgyConversationPlatform({ sidecarClient, logger });
const registry = new PlatformRegistry({ defaultPlatform: "dsh" })
  .register(dshPlatform)
  .register(agyPlatform);
const executionEngine = createExecutionEngine({
  dshPlatform,
  agyPlatform,
  notifier,
  logger,
});
const dispatcher = createDispatcher({ registry, logger, notifier });

const server = createMcpServer({
  input: process.stdin,
  output: process.stdout,
  dispatcher,
  executionEngine,
  version: pkg.version,
  logger,
});

// 重启自举对账：异步核验遗留在途记录并仅针对真实未结波次/批次补发中断提醒或恢复轮询（不阻塞 stdio 初始化）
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
