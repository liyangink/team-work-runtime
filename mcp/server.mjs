import { StringDecoder } from "node:string_decoder";
import { dispatchToolCall, getToolDefinitions, MCP_INSTRUCTIONS } from "./tools.mjs";

const SUPPORTED_PROTOCOL_VERSION = "2024-11-05";
const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 标准 Stdio MCP JSON-RPC 2.0 协议壳（支持抽象双工流注入单测）。
 */
export function createMcpServer({
  input = process.stdin,
  output = process.stdout,
  dispatcher,
  executionEngine = null,
  appUi = null,
  env = process.env,
  version = "0.0.0",
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
  logger,
} = {}) {
  const decoder = new StringDecoder("utf8");
  let buf = "";
  let closed = false;
  let closingPromise = null;
  let rejectingOversized = false;
  let writeChain = Promise.resolve();
  const inFlight = new Set();

  function sendMessage(msg) {
    if (closed) return Promise.resolve();
    const line = JSON.stringify(msg) + "\n";
    writeChain = writeChain.then(
      () =>
        new Promise((resolve) => {
          if (closed || output.destroyed) {
            resolve();
            return;
          }
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            output.off?.("drain", done);
            output.off?.("close", done);
            output.off?.("error", done);
            resolve();
          };
          output.on("close", done);
          output.on("error", done);
          try {
            const ok = output.write(line);
            if (ok) done();
            else output.once("drain", done);
          } catch {
            done();
          }
        }),
    );
    return writeChain;
  }

  async function handleRequest(msg) {
    if (!isPlainObject(msg)) {
      await sendMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "无效请求" } });
      return;
    }
    const hasId = Object.hasOwn(msg, "id") && msg.id !== undefined;
    const method = msg.method;

    // 忽略纯通知
    if (!hasId) return;

    if (typeof method !== "string" || !method) {
      await sendMessage({ jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "请求缺少有效 method" } });
      return;
    }

    try {
      let result;
      if (method === "initialize") {
        if (msg.params !== undefined && !isPlainObject(msg.params)) {
          const err = new Error("initialize params 必须是对象");
          err.code = -32602;
          throw err;
        }
        result = {
          protocolVersion: msg.params?.protocolVersion ?? SUPPORTED_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            ...(appUi ? { resources: { listChanged: false } } : {}),
          },
          serverInfo: {
            name: "team-work-runtime",
            version,
          },
          instructions: MCP_INSTRUCTIONS,
        };
      } else if (method === "ping") {
        result = {};
      } else if (method === "resources/list" && appUi) {
        result = { resources: appUi.listResources() };
      } else if (method === "resources/read" && appUi) {
        if (!isPlainObject(msg.params) || typeof msg.params.uri !== "string" || !msg.params.uri.trim()) {
          const err = new Error("resources/read params.uri 必须是非空字符串");
          err.code = -32602;
          throw err;
        }
        result = await appUi.readResource(msg.params.uri.trim());
      } else if (method === "tools/list") {
        result = {
          tools: getToolDefinitions({
            includeDirect: Boolean(executionEngine),
            includeAppUi: Boolean(appUi),
            disableAppWrite: Boolean(appUi?.isWriteDisabled?.()),
          }),
        };
      } else if (method === "tools/call") {
        if (!isPlainObject(msg.params) || typeof msg.params.name !== "string" || !msg.params.name) {
          const err = new Error("tools/call params.name 必须是非空字符串");
          err.code = -32602;
          throw err;
        }
        if (msg.params.arguments !== undefined && !isPlainObject(msg.params.arguments)) {
          const err = new Error("tools/call params.arguments 必须是 JSON 对象");
          err.code = -32602;
          throw err;
        }
        const toolName = msg.params.name;
        const toolArgs = msg.params.arguments ?? {};
        let payload;
        try {
          payload = await dispatchToolCall(toolName, toolArgs, dispatcher, { executionEngine, appUi, env });
        } catch (toolErr) {
          // 协议层参数校验失败与未知工具仍返回 JSON-RPC -32602；业务运行时诊断错误保留其 code 并转可读 isError 回执
          if (typeof toolErr?.code === "number") throw toolErr;
          const errCode = typeof toolErr?.code === "string" && toolErr.code.trim()
            ? toolErr.code.trim()
            : "TOOL_EXECUTION_ERROR";
          payload = { ok: false, code: errCode, message: String(toolErr?.message ?? toolErr) };
        }
        const isError = payload?.ok === false;
        result = {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          ...(isError ? { isError: true } : {}),
        };
      } else {
        await sendMessage({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `未知的 MCP 方法：${method}` },
        });
        return;
      }
      await sendMessage({ jsonrpc: "2.0", id: msg.id, result });
    } catch (error) {
      logger?.info?.("mcp-request-error", { detail: { method, error: String(error?.message ?? error) } });
      await sendMessage({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: typeof error?.code === "number" ? error.code : -32603,
          message: String(error?.message ?? error),
        },
      });
    }
  }

  let readChain = Promise.resolve();
  const onData = (chunk) => {
    if (closed || rejectingOversized) return;
    buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
    if (!buf.includes("\n") && Buffer.byteLength(buf, "utf8") > maxFrameBytes) {
      rejectingOversized = true;
      buf = "";
      readChain = readChain
        .then(() => sendMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "单帧长度超出限制" } }))
        .catch(() => {});
      void readChain.then(() => close());
      return;
    }
    if (!buf.includes("\n")) return;
    const parts = buf.split("\n");
    buf = parts.pop() ?? "";
    const lines = [];
    for (const rawLine of parts) {
      if (Buffer.byteLength(rawLine, "utf8") > maxFrameBytes) {
        rejectingOversized = true;
        buf = "";
        readChain = readChain
          .then(() => sendMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "单帧长度超出限制" } }))
          .catch(() => {});
        void readChain.then(() => close());
        return;
      }
      const trimmed = rawLine.trim();
      if (trimmed) lines.push(trimmed);
    }
    if (lines.length === 0) return;
    readChain = readChain
      .then(async () => {
        for (const line of lines) {
          if (closed) break;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            await sendMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
            continue;
          }
          // 并发执行每个合法请求，使慢 tw-dispatch 不阻塞并发到达的 ping 或 tw-progress
          const p = handleRequest(msg)
            .catch((err) => {
              logger?.info?.("mcp-dispatch-error", { detail: String(err?.message ?? err) });
            })
            .finally(() => {
              inFlight.delete(p);
            });
          inFlight.add(p);
        }
      })
      .catch((err) => {
        logger?.info?.("mcp-read-error", { detail: String(err?.message ?? err) });
      });
  };

  input.on("data", onData);
  const onEnd = () => close();
  input.on("end", onEnd);
  input.on("close", onEnd);

  function close() {
    if (closingPromise) return closingPromise;
    closed = true;
    closingPromise = (async () => {
      input.off?.("data", onData);
      input.off?.("end", onEnd);
      input.off?.("close", onEnd);
      try { decoder.end(); } catch {}
      await readChain;
      await Promise.allSettled([...inFlight]);
      await writeChain;
    })();
    return closingPromise;
  }

  return { close };
}
