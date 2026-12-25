#!/usr/bin/env node
// 自包含 twr-wakeup Sidecar：监听 Unix Socket，收到事件立即 ACK 后通过 agentapi 唤醒原 AGY 对话。
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { projectBoard } from "../../../../runtime/board.mjs";
import { readTask } from "../../../../runtime/store.mjs";
import { createMemberRegistry } from "../../member-registry.mjs";

const execFileAsync = promisify(execFile);
const MACOS_SUN_PATH_SAFE_MAX = 99;
const DEFAULT_MAX_FRAME_BYTES = 1024 * 1024;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_ROTATIONS = 3;
const STANDBY_PROBE_INTERVAL_MS = 15000;
const DEFAULT_MAX_RPC_FRAME_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_PROMPT_BYTES = 128 * 1024;
const DEFAULT_MAX_REPLY_BYTES = 64 * 1024;
const DEFAULT_PREVIEW_BYTES = 600;
const MODEL_LIST_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_STOP_IDLE_GRACE_MS = 15 * 60 * 1000;

function resolveHomeDir(env = process.env) {
  const h =
    (typeof env?.HOME === "string" && env.HOME.trim()) ||
    (typeof env?.USERPROFILE === "string" && env.USERPROFILE.trim());
  return h || os.homedir();
}

export function defaultWakeSocketPath(env = process.env) {
  const custom = env?.TWR_WAKE_SOCKET?.trim();
  return custom || path.join(resolveHomeDir(env), ".team-work", "agy-wake.sock");
}

export function defaultRpcSocketPath(env = process.env) {
  const custom = env?.TWR_RPC_SOCKET?.trim();
  return custom || path.join(resolveHomeDir(env), ".team-work", "agy-rpc.sock");
}

export function defaultRuntimeSettingsPath(env = process.env) {
  const custom = env?.TWR_RUNTIME_SETTINGS_PATH?.trim();
  return custom || path.join(resolveHomeDir(env), ".team-work", "mcp", "runtime-settings.json");
}

export function defaultPanelSessionsPath(env = process.env) {
  const custom = env?.TWR_PANEL_STATE_PATH?.trim() || env?.TWR_PANEL_SESSIONS_PATH?.trim();
  return custom || path.join(resolveHomeDir(env), ".team-work", "mcp", "twr-panel-state.json");
}

export function defaultStreamsDir(env = process.env) {
  const custom = env?.TWR_STREAMS_DIR?.trim();
  return custom || path.join(resolveHomeDir(env), ".team-work", "mcp", "streams");
}

function truncateUtf8Bytes(text, maxBytes, suffix = "...") {
  if (typeof text !== "string" || !text) return { text: "", truncated: false };
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  const suffixBuf = Buffer.from(suffix, "utf8");
  const budget = Math.max(0, maxBytes - suffixBuf.length);
  let end = budget;
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString("utf8") + suffix, truncated: true };
}

function sanitizePreviewBytes(text, maxBytes = DEFAULT_PREVIEW_BYTES) {
  if (typeof text !== "string") return "";
  const cleaned = redactSecrets(text).replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  return truncateUtf8Bytes(cleaned, maxBytes, "...").text;
}

function redactSecrets(text) {
  return String(text)
    .replace(
      /("(?:[^"]*(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^"]*)"\s*:\s*)"(?:\\.|[^"\\])*"/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /('(?:[^']*(?:api[_-]?key|token|secret|password|passwd|csrf|authorization|cookie|credential)[^']*)'\s*:\s*)'(?:\\.|[^'\\])*'/gi,
      "$1'[REDACTED]'",
    )
    .replace(/\bAuthorization\s*:\s*(?:(?:Bearer|Basic|Digest|Token|ApiKey)\s+)?\S+/gi, "Authorization: [REDACTED]")
    .replace(/\b(?:Bearer|token|api[_-]?key|secret|password|passwd|csrf|authorization|access[_-]?token|refresh[_-]?token)\b[=:\s]+\S+/gi, "[REDACTED]");
}

function cleanText(text, maxLen = 200) {
  if (typeof text !== "string") return "";
  const cleaned = redactSecrets(text).replace(/[\x00-\x1f\x7f]+/g, " ").trim();
  return maxLen > 0 && cleaned.length > maxLen ? cleaned.slice(0, maxLen - 3) + "..." : cleaned;
}

function cleanProjectPath(projectRoot) {
  if (typeof projectRoot !== "string") return "";
  return projectRoot.replace(/[\x00-\x1f\x7f]+/g, " ").trim();
}

function sanitizeLogValue(value, keyHint = "") {
  if (value === null || value === undefined) return value;
  if (/token|secret|apikey|api_key|password|authorization|csrf|prompt|delivery|content/i.test(keyHint)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    return redactSecrets(value).replace(/[\r\n]+/g, " ").slice(0, 160);
  }
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => sanitizeLogValue(item, keyHint));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeLogValue(v, k);
    }
    return out;
  }
  return value;
}

const WAKE_LEVEL_RANK = { off: 0, info: 1, warn: 1, debug: 2 };

export function createWakeLogger({
  logDir = process.env.TWR_LOG_DIR || path.join(os.homedir(), ".team-work", "logs"),
  filename = "agy-wakeup.jsonl",
  level = process.env.TWR_LOG_LEVEL || "info",
  runtimeSettingsPath,
} = {}) {
  let queue = Promise.resolve();
  let lastMtimeMs = -1;
  let cachedSettings = null;

  function readRuntimeSettingsIfUpdated() {
    if (!runtimeSettingsPath) return null;
    try {
      const st = fs.statSync(runtimeSettingsPath);
      if (st.mtimeMs === lastMtimeMs && cachedSettings) return cachedSettings;
      const parsed = JSON.parse(fs.readFileSync(runtimeSettingsPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        lastMtimeMs = st.mtimeMs;
        cachedSettings = parsed;
      }
    } catch {}
    return cachedSettings;
  }

  function resolveEffective() {
    const settings = readRuntimeSettingsIfUpdated();
    const effectiveDir = (typeof settings?.logDir === "string" && settings.logDir.trim()) || logDir;
    const effectiveLevel = (typeof settings?.logLevel === "string" && settings.logLevel.trim()) || level;
    const maxRank = WAKE_LEVEL_RANK[String(effectiveLevel).toLowerCase()] ?? 1;
    return { effectiveDir, logPath: path.join(effectiveDir, filename), maxRank };
  }

  async function rotateIfNeeded(targetPath) {
    try {
      const st = await fsp.stat(targetPath);
      if (st.size < MAX_LOG_BYTES) return;
      for (let i = MAX_LOG_ROTATIONS; i >= 1; i--) {
        const src = i === 1 ? targetPath : `${targetPath}.${i - 1}`;
        const dst = `${targetPath}.${i}`;
        if (fs.existsSync(src)) await fsp.rename(src, dst).catch(() => {});
      }
    } catch {}
  }

  function write(entryLevel, event, detail) {
    const { effectiveDir, logPath: targetPath, maxRank } = resolveEffective();
    const entryRank = WAKE_LEVEL_RANK[entryLevel] ?? 1;
    if (maxRank === 0 || entryRank > maxRank) return;
    const rec = {
      ts: new Date().toISOString(),
      level: entryLevel,
      component: "twr-wakeup",
      event,
      ...(detail !== undefined ? { detail: sanitizeLogValue(detail, "detail") } : {}),
    };
    const line = JSON.stringify(rec) + "\n";
    queue = queue.then(async () => {
      await fsp.mkdir(effectiveDir, { recursive: true, mode: 0o700 });
      await rotateIfNeeded(targetPath);
      await fsp.appendFile(targetPath, line, { encoding: "utf8", mode: 0o600 });
    }).catch(() => {});
  }

  return {
    get logPath() {
      return resolveEffective().logPath;
    },
    info: (event, detail) => write("info", event, detail),
    warn: (event, detail) => write("warn", event, detail),
    debug: (event, detail) => write("debug", event, detail),
    flush: () => queue,
  };
}

/**
 * 将 Sidecar 收到的唤醒事件格式化为紧凑安全的中文提示与标题。
 */
export function formatWakeMessage(event = {}) {
  const taskId = cleanText(event.taskId || event.task || "unknown", 64);
  const projectRoot = cleanProjectPath(event.projectRoot || "");
  const kind = event.event;

  if (kind === "twr-attempt-settled") {
    const attemptId = cleanText(event.attemptId || "-", 48);
    const role = cleanText(event.role || "member", 24);
    const target = event.unitId
      ? `unitId=${cleanText(event.unitId, 48)}`
      : event.reviewId
        ? `reviewId=${cleanText(event.reviewId, 48)}`
        : "";
    const statusText = cleanText(event.status || "settled", 32);
    const submittedText = event.submitted === true ? "已调用 tw-submit 交卷" : "未调用 tw-submit";
    const verdictText = event.verdict ? `，裁决=${cleanText(event.verdict, 24)}` : "";
    const errText = event.error ? `；异常：${cleanText(event.error, 160)}` : "";
    const reportPath = cleanText(event.reportPath, 0).replace(/[\u2028\u2029]/g, " ").trim();
    const lines = [
      `[TWR 实例结项] 任务「${taskId}」${role}（${attemptId}${target ? `，${target}` : ""}）：${statusText}，${submittedText}${verdictText}${errText}。`,
      projectRoot
        ? `请调用只读 tw-board({ projectRoot: "${projectRoot}", taskId: "${taskId}" }) 核实看板状态、交付/审查详情及后续依赖放飞包。`
        : `请调用 tw-board 核实任务「${taskId}」看板状态。`,
    ];
    if (reportPath) lines.push(`报告（相对项目根，可直接读取）：${reportPath}`);
    return {
      title: `TWR 实例结项 #${taskId}`,
      content: lines.join("\n"),
    };
  }

  if (kind === "twr-attempt-unobserved") {
    const attemptId = cleanText(event.attemptId || "-", 48);
    const role = cleanText(event.role || "member", 24);
    const unitPart = event.unitId ? `（unitId=${cleanText(event.unitId, 48)}）` : "";
    const lines = [
      `[TWR 写者失联告警] 任务「${taskId}」实例 ${attemptId}${unitPart}（${role}）未能确认宿主已停写，相关写租约已进入安全锁定保护状态。`,
      projectRoot
        ? `请先调用 tw-board({ projectRoot: "${projectRoot}", taskId: "${taskId}" }) 查看告警并人工核查现场；确认停写后再调 tw-dispatch({ projectRoot: "${projectRoot}", taskId: "${taskId}", action: "unlock", ... })。`
        : `请核查现场后通过 tw-dispatch(action:"unlock") 解锁。`,
    ];
    return {
      title: `TWR 写者失联告警 #${taskId}`,
      content: lines.join("\n"),
    };
  }

  if (kind === "twr-attempt-stalled") {
    const attemptId = cleanText(event.attemptId || "-", 48);
    const sk = cleanText(event.sessionKey || "-", 48);
    const idleSec = typeof event.idleSec === "number" ? event.idleSec : 0;
    const lines = [
      `[TWR 成员静默告警] 任务「${taskId}」实例 ${attemptId}（${sk}）已静默约 ${idleSec} 秒无新进展。`,
      projectRoot
        ? `可调用 tw-board({ projectRoot: "${projectRoot}", taskId: "${taskId}" }) 检查状态；确认卡死可调用 tw-dispatch(action:"stop") 撤权停止。`
        : `请核实该成员是否阻塞或需要撤权停止。`,
    ];
    return {
      title: `TWR 成员静默告警 #${taskId}`,
      content: lines.join("\n"),
    };
  }

  if (kind === "agent-batch-settled") {
    const batchId = cleanText(event.batchId || "-", 48);
    const results = Array.isArray(event.results) ? event.results : [];
    const lines = [
      `[异构子代理结项] 批次 ${batchId} 全部成员已结束（共 ${results.length} 名）：`,
    ];
    for (const r of results.slice(0, 12)) {
      const label = cleanText(r?.title || r?.model || r?.sessionKey || r?.sessionId || "agent", 48);
      const platform = cleanText(r?.platform || "-", 12);
      const status = cleanText(r?.status || "done", 16);
      const errText = r?.error ? `；错误：${cleanText(r.error, 140)}` : "";
      const summary =
        r?.lastReplyPreview
          ? `；末轮摘要：${sanitizePreviewBytes(r.lastReplyPreview, DEFAULT_PREVIEW_BYTES)}`
          : r?.lastText
            ? `；末轮摘要：${sanitizePreviewBytes(r.lastText, DEFAULT_PREVIEW_BYTES)}`
            : "";
      lines.push(`- [${platform}] ${label}（${cleanText(r?.sessionKey || r?.sessionId || "-", 48)}）：${status}${errText}${summary}`);
    }
    lines.push(`如需查看某个成员完整回复，可调用 agent-status({ batchId: "${batchId}", action: "result"${projectRoot ? `, projectRoot: "${projectRoot}"` : ""} })。`);
    return {
      title: `异构成员结项 #${batchId}`,
      content: lines.join("\n"),
    };
  }

  if (kind === "agent-batch-stalled") {
    const batchId = cleanText(event.batchId || "-", 48);
    const label = cleanText(event.title || event.sessionKey || event.sessionId || "-", 48);
    const platform = cleanText(event.platform || "-", 12);
    const idleSec = typeof event.idleSec === "number" ? event.idleSec : 0;
    const action = event.currentAction ? `，最后动作：${cleanText(event.currentAction, 80)}` : "";
    const lines = [
      `[异构成员静默告警] 批次 ${batchId} [${platform}] ${label}（${cleanText(event.sessionKey || event.sessionId || "-", 48)}）已静默约 ${idleSec} 秒${action}。`,
      `可调用只读 agent-status({ batchId: "${batchId}", action: "status"${projectRoot ? `, projectRoot: "${projectRoot}"` : ""} }) 核查状态，或调用 agent-dispatch({ action: "cancel", batchId: "${batchId}"${projectRoot ? `, projectRoot: "${projectRoot}"` : ""} }) 取消。`,
    ];
    return {
      title: `异构成员静默告警 #${batchId}`,
      content: lines.join("\n"),
    };
  }

  return {
    title: `TWR 事件通知 #${taskId}`,
    content: `[TWR 通知] 任务「${taskId}」收到事件 ${cleanText(String(kind || "unknown"), 48)}，请调用 tw-board 核实任务状态。`,
  };
}

/**
 * 构造 agentapi send-message 精确命令行：
 * M0.1 实测固化：ANTIGRAVITY_AGENTAPI_EXE 指向 language_server 本体，首参必须为 "agentapi"。
 */
export function buildAgentApiInvocation({ conversationId, title, content, model, env = process.env }) {
  const flags = [];
  if (typeof title === "string" && title.trim()) {
    flags.push(`--title=${title.trim()}`);
  }
  if (env?.TWR_WAKE_AS_USER === "1") {
    flags.push("--as-user");
    if (typeof model === "string" && model.trim()) {
      flags.push(`--model=${model.trim()}`);
    }
  }
  const subArgs = ["send-message", ...flags, conversationId, content];
  const exe = env?.ANTIGRAVITY_AGENTAPI_EXE?.trim();
  if (exe) {
    return { command: exe, args: ["agentapi", ...subArgs] };
  }
  return { command: "agentapi", args: subArgs };
}

function writeSocketChunk(socket, text) {
  if (socket.destroyed) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      socket.off?.("drain", done);
      socket.off?.("close", done);
      socket.off?.("error", done);
      resolve();
    };
    socket.on("close", done);
    socket.on("error", done);
    try {
      const ok = socket.write(text);
      if (ok) done();
      else socket.once("drain", done);
    } catch {
      done();
    }
  });
}

/**
 * 将单条 NDJSON 唤醒事件流绑定到 Socket / 内存双工流：
 * 收到合法 JSON 后第一时间回传 { ack: true } 再触发异步事件处理。
 */
export function attachWakeConnection({
  socket,
  onEvent,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
  logger,
  onClose,
}) {
  const decoder = new StringDecoder("utf8");
  let pendingText = "";
  let pendingBytes = 0;
  let closed = false;
  let rejectingOversized = false;
  let closingPromise = null;
  let writeChain = Promise.resolve();
  let readChain = Promise.resolve();

  function sendJson(obj) {
    if (closed || socket.destroyed) return Promise.resolve();
    const payload = JSON.stringify(obj) + "\n";
    writeChain = writeChain.then(() => writeSocketChunk(socket, payload));
    return writeChain;
  }

  function close({ graceful = false } = {}) {
    if (closingPromise) return closingPromise;
    closed = true;
    closingPromise = (async () => {
      try { decoder.end(); } catch {}
      await readChain;
      await writeChain;
      if (!socket.destroyed) {
        if (graceful && typeof socket.end === "function") {
          await new Promise((resolve) => {
            const t = setTimeout(() => {
              try { socket.destroy(); } catch {}
              resolve();
            }, 150);
            t.unref?.();
            try {
              socket.end(() => {
                clearTimeout(t);
                try { socket.destroy(); } catch {}
                resolve();
              });
            } catch {
              clearTimeout(t);
              resolve();
            }
          });
        } else {
          try { socket.destroy(); } catch {}
        }
      }
      await onClose?.();
    })();
    return closingPromise;
  }

  function enqueueLines(lines) {
    if (lines.length === 0) return;
    readChain = readChain
      .then(async () => {
        for (const line of lines) {
          if (closed) break;
          let msg;
          try {
            msg = JSON.parse(line);
          } catch {
            await sendJson({ ack: false, error: "PARSE_ERROR" });
            continue;
          }
          if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
            await sendJson({ ack: false, error: "INVALID_EVENT" });
            continue;
          }
          await sendJson({ ack: true });
          void Promise.resolve(onEvent?.(msg)).catch((err) => {
            logger?.warn?.("wake-handler-error", String(err?.message ?? err));
          });
        }
      })
      .catch((err) => {
        logger?.warn?.("wake-connection-error", String(err?.message ?? err));
      });
  }

  socket.on("data", (chunk) => {
    if (closed || rejectingOversized) return;
    const textChunk = typeof chunk === "string" ? chunk : decoder.write(chunk);
    pendingText += textChunk;
    pendingBytes += Buffer.byteLength(textChunk, "utf8");

    if (!pendingText.includes("\n")) {
      if (pendingBytes > maxFrameBytes) {
        rejectingOversized = true;
        pendingText = "";
        pendingBytes = 0;
        readChain = readChain
          .then(() => sendJson({ ack: false, error: "FRAME_TOO_LARGE" }))
          .catch(() => {});
        void readChain.then(() => close({ graceful: true }));
      }
      return;
    }

    const parts = pendingText.split("\n");
    const tail = parts.pop() ?? "";
    pendingText = tail;
    pendingBytes = Buffer.byteLength(tail, "utf8");

    const lines = [];
    for (const rawPart of parts) {
      if (Buffer.byteLength(rawPart, "utf8") > maxFrameBytes) {
        // 先保留并派发之前已收到的合法前置帧，再拒绝超长帧
        enqueueLines(lines);
        rejectingOversized = true;
        pendingText = "";
        pendingBytes = 0;
        readChain = readChain
          .then(() => sendJson({ ack: false, error: "FRAME_TOO_LARGE" }))
          .catch(() => {});
        void readChain.then(() => close({ graceful: true }));
        return;
      }
      const trimmed = rawPart.trim();
      if (trimmed) lines.push(trimmed);
    }
    enqueueLines(lines);
  });

  socket.on("close", () => {
    void close();
  });
  socket.on("error", () => {
    void close();
  });

  return { close };
}

function probeLiveSocket(socketPath, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      finish({ alive: false, code: "ETIMEDOUT" });
    }, timeoutMs);
    sock.once("connect", () => {
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      finish({ alive: true });
    });
    sock.once("error", (error) => {
      clearTimeout(timer);
      finish({ alive: false, code: error?.code ?? "ERROR" });
    });
  });
}

export function createWakeupServer({
  socketPath = defaultWakeSocketPath(),
  onEvent,
  maxConnections = 32,
  probeSocket = probeLiveSocket,
  createServerFn = net.createServer,
  logger,
} = {}) {
  if (typeof socketPath !== "string" || !socketPath.trim()) {
    throw new Error("socketPath 必须是非空字符串");
  }
  const targetPath = socketPath.trim();
  if (Buffer.byteLength(targetPath, "utf8") > MACOS_SUN_PATH_SAFE_MAX) {
    throw new Error(`socketPath 字节长度不能超过 ${MACOS_SUN_PATH_SAFE_MAX}：${targetPath}`);
  }

  let server = null;
  let ownedInode = null;
  let closed = false;
  const activeHandles = new Set();

  async function start() {
    if (closed) throw new Error("服务端已关闭");
    await fsp.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
    let existed = false;
    try {
      await fsp.lstat(targetPath);
      existed = true;
    } catch {}

    if (existed) {
      const probe = await probeSocket(targetPath);
      if (probe.alive) {
        logger?.warn?.("wake-socket-already-alive", targetPath);
        return { listening: false, skipped: true, socketPath: targetPath };
      }
      if (probe.code === "ETIMEDOUT") {
        throw new Error(`检测到既有唤醒 Socket 探活超时：${targetPath}`);
      }
      if (probe.code === "EPERM" || probe.code === "EACCES") {
        throw new Error(`探测既有唤醒 Socket 权限被拒（${probe.code}）：${targetPath}`);
      }
      if (probe.code === "ECONNREFUSED" || probe.code === "ENOENT" || probe.code === "ENOTSOCK") {
        await fsp.unlink(targetPath).catch(() => {});
      }
    }

    server = createServerFn((socket) => {
      if (closed || activeHandles.size >= maxConnections) {
        socket.destroy();
        return;
      }
      const handle = attachWakeConnection({
        socket,
        onEvent,
        logger,
        onClose: () => {
          activeHandles.delete(handle);
        },
      });
      activeHandles.add(handle);
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(targetPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (err) => {
      logger?.warn?.("wake-server-error", String(err?.message ?? err));
    });
    await fsp.chmod(targetPath, 0o600);
    const st = await fsp.lstat(targetPath);
    ownedInode = { dev: st.dev, ino: st.ino };
    return { listening: true, skipped: false, socketPath: targetPath };
  }

  async function close() {
    if (closed) return;
    closed = true;
    const activeServer = server;
    server = null;
    const serverClosed = activeServer
      ? new Promise((resolve) => activeServer.close(() => resolve()))
      : Promise.resolve();
    await Promise.allSettled([...activeHandles].map((item) => item.close()));
    activeHandles.clear();
    await serverClosed;
    if (ownedInode) {
      const expected = ownedInode;
      ownedInode = null;
      try {
        const cur = await fsp.lstat(targetPath);
        // 核对 inode 一致性，防止晚退出旧实例误删新实例创建的 .sock
        if (cur.dev === expected.dev && cur.ino === expected.ino) {
          await fsp.unlink(targetPath);
        }
      } catch {}
    }
  }

  return { start, close, socketPath: targetPath };
}

/**
 * 创建按 conversationId 分桶串行、跨会话并发的 agentapi 发送调度器（上限 maxConcurrent）。
 */
export function createBucketedSender({
  execFileFn = execFileAsync,
  maxConcurrent = 8,
  defaultTimeoutMs = 15000,
  env = process.env,
} = {}) {
  const buckets = new Map();
  let active = 0;
  const waiters = [];

  async function acquireSlot() {
    if (active < maxConcurrent) {
      active += 1;
      return;
    }
    await new Promise((resolve) => waiters.push(resolve));
    active += 1;
  }

  function releaseSlot() {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) next();
  }

  function send({ conversationId, title, content, model, envOverride, timeoutMs = defaultTimeoutMs }) {
    const convId = typeof conversationId === "string" ? conversationId.trim() : "";
    if (!convId) return Promise.reject(new Error("缺少有效 conversationId"));
    const prev = buckets.get(convId) ?? Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(async () => {
        await acquireSlot();
        try {
          const { command, args } = buildAgentApiInvocation({
            conversationId: convId,
            title,
            content,
            model,
            env: envOverride ?? env,
          });
          return await execFileFn(command, args, { timeout: timeoutMs });
        } finally {
          releaseSlot();
        }
      });
    const tracked = run.finally(() => {
      if (buckets.get(convId) === tracked) {
        buckets.delete(convId);
      }
    });
    tracked.catch(() => {});
    buckets.set(convId, tracked);
    return run;
  }

  async function drain() {
    await Promise.allSettled([...buckets.values()]);
  }

  return { send, drain };
}

function makeRpcError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function deriveModelFamily(modelId) {
  const lower = String(modelId || "").trim().toLowerCase();
  if (!lower) return "unknown";
  if (lower.startsWith("claude")) return "claude";
  if (lower.startsWith("gemini")) return "gemini";
  if (lower.startsWith("gpt")) return "gpt";
  return lower.split(/[-_]/)[0] || "unknown";
}

function parseAvailableModelsFromError(errorText) {
  const text = String(errorText ?? "");
  const match = text.match(/available models\s*:\s*([^\n\r}]+)/i);
  if (!match) return [];
  const segment = (match[1].split(/[;()\r\n]|\.(?=\s|$)/)[0] ?? "").replace(/["\[\]]/g, "");
  const stopWords = new Set(["or", "and", "the", "id", "model", "models", "none", "unknown"]);
  const ids = segment
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => s && /^[a-z0-9][a-z0-9._/-]*[a-z0-9]$/i.test(s) && !stopWords.has(s.toLowerCase()));
  const seen = new Set();
  const models = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, model: id, family: deriveModelFamily(id) });
  }
  return models;
}

function isAssistantTranscriptLine(obj) {
  if (!obj || typeof obj !== "object") return false;
  if (obj.source === "MODEL" && obj.type === "PLANNER_RESPONSE" && typeof obj.content === "string" && obj.content.trim()) {
    return true;
  }
  if (obj.role === "assistant" && typeof obj.content === "string" && obj.content.trim()) {
    return true;
  }
  return false;
}

function extractLastActivityFromLine(obj) {
  if (!obj || typeof obj !== "object") return "";
  if (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0) {
    const names = obj.tool_calls.map((tc) => tc?.name).filter(Boolean).slice(0, 3);
    if (names.length > 0) return `tool: ${names.join(", ")}`;
  }
  if (isAssistantTranscriptLine(obj)) {
    return sanitizePreviewBytes(obj.content, 120);
  }
  return "";
}

/**
 * 构建 Sidecar 暴露给 tw-mcp 的 4 个 AGY 代理方法。
 */
export function createAgyRpcHandlers({
  lsAddress,
  csrfToken,
  agentapiExe,
  appDataDir,
  convRpcFn,
  execFileFn = execFileAsync,
  sender,
  logger,
  maxPromptBytes = DEFAULT_MAX_PROMPT_BYTES,
  env = process.env,
  memberRegistry,
  stopIdleGraceMs,
  nowFn = Date.now,
} = {}) {
  const effectiveAppData =
    (typeof appDataDir === "string" && appDataDir.trim()) ||
    env?.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
    path.join(resolveHomeDir(env), ".gemini", "antigravity");

  const effectiveLsAddress = (typeof lsAddress === "string" && lsAddress.trim()) || env?.ANTIGRAVITY_LS_ADDRESS?.trim() || "";
  const effectiveCsrf = (typeof csrfToken === "string" && csrfToken.trim()) || env?.ANTIGRAVITY_CSRF_TOKEN?.trim() || "";
  const effectiveEnv = {
    ...env,
    ...(agentapiExe ? { ANTIGRAVITY_AGENTAPI_EXE: agentapiExe } : {}),
  };
  const bucketSender = sender ?? createBucketedSender({ execFileFn, env: effectiveEnv });
  const registry = memberRegistry ?? createMemberRegistry({ env: effectiveEnv });
  const configuredGraceMs = stopIdleGraceMs ?? Number(effectiveEnv.TWR_STOP_IDLE_GRACE_MS);
  const effectiveStopIdleGraceMs = Number.isSafeInteger(configuredGraceMs) && configuredGraceMs > 0
    ? configuredGraceMs : DEFAULT_STOP_IDLE_GRACE_MS;

  const callConvRpc = convRpcFn ?? (async (method, body) => {
    if (!effectiveLsAddress) {
      throw makeRpcError("AGY_AUTH_OR_LS_ERROR", "缺少 ANTIGRAVITY_LS_ADDRESS，无法连接本机 Language Server");
    }
    const res = await fetch(`http://${effectiveLsAddress}/product.v1.ConversationService/${method}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": effectiveCsrf,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, text, json };
  });

  let modelsCache = null;

  async function listModels({ force = false } = {}) {
    if (!force && modelsCache && Date.now() - modelsCache.fetchedAt < MODEL_LIST_CACHE_TTL_MS) {
      return { models: modelsCache.models, fetchedAt: modelsCache.fetchedAt, cached: true };
    }
    let res;
    try {
      res = await callConvRpc("CreateConversation", {
        model: "__twr_probe_invalid_model__",
        title: "twr-model-probe",
      });
    } catch (err) {
      throw makeRpcError("AGY_MODEL_LIST_UNAVAILABLE", `拉取 AGY 可用模型失败：${String(err?.message ?? err)}`);
    }
    const msgText = res?.json?.message || res?.text || "";
    const models = parseAvailableModelsFromError(msgText);
    if (models.length === 0) {
      throw makeRpcError("AGY_MODEL_LIST_UNAVAILABLE", `无法从 AGY Language Server 解析可用模型列表（status=${res?.status ?? "unknown"}）`);
    }
    const fetchedAt = Date.now();
    modelsCache = { models, fetchedAt };
    return { models, fetchedAt, cached: false };
  }

  async function createSession(params = {}) {
    const leadConversationId = typeof params.leadConversationId === "string" ? params.leadConversationId.trim() : "";
    const model = typeof params.model === "string" ? params.model.trim() : "";
    const createOnly = params.createOnly === true;
    const prompt = typeof params.prompt === "string" ? params.prompt : "";
    const title = typeof params.title === "string" ? params.title.trim() : "";
    const tags = Array.isArray(params.tags) ? params.tags.filter((t) => typeof t === "string" && t.trim()) : undefined;

    if (!leadConversationId) {
      throw makeRpcError("INVALID_PARAMS", "agy/create_session 缺少非空 leadConversationId");
    }
    if (!model) {
      throw makeRpcError("INVALID_PARAMS", "agy/create_session 缺少非空 model");
    }
    if (!createOnly && !prompt.trim()) {
      throw makeRpcError("INVALID_PARAMS", "agy/create_session 缺少非空 prompt");
    }

    let leadRes;
    try {
      leadRes = await callConvRpc("GetConversation", { conversationId: leadConversationId });
    } catch (err) {
      throw makeRpcError("AGY_AUTH_OR_LS_ERROR", `查询 Lead 对话项目失败：${String(err?.message ?? err)}`);
    }
    if (!leadRes?.ok) {
      throw makeRpcError("AGY_PROJECT_UNRESOLVED", `无法从 Lead 对话 (${leadConversationId}) 获取 projectId（status=${leadRes?.status}）`);
    }
    const leadConv = leadRes.json?.conversation ?? leadRes.json;
    const projectId = typeof leadConv?.metadata?.projectId === "string" ? leadConv.metadata.projectId.trim() : "";
    if (!projectId) {
      throw makeRpcError("AGY_PROJECT_UNRESOLVED", `Lead 对话 (${leadConversationId}) 缺少 metadata.projectId，拒绝回退环境变量猜测`);
    }

    let createRes;
    try {
      createRes = await callConvRpc("CreateConversation", {
        projectId,
        ...(title ? { title } : {}),
        model,
        ...(tags?.length ? { tags } : {}),
        ...(!createOnly && prompt.trim() ? { prompt: [{ text: prompt }] } : {}),
      });
    } catch (err) {
      throw makeRpcError("AGY_AUTH_OR_LS_ERROR", `创建 AGY 成员对话失败：${String(err?.message ?? err)}`);
    }

    if (!createRes?.ok) {
      const detail = String(createRes?.json?.message || createRes?.text || "");
      if (createRes?.status === 400 || /invalid_argument|available models|model/i.test(detail)) {
        throw makeRpcError("AGY_MODEL_INVALID", `AGY 模型无效 (${model})：${detail.slice(0, 300)}`);
      }
      throw makeRpcError("AGY_AUTH_OR_LS_ERROR", `AGY CreateConversation 失败（status=${createRes?.status}）：${detail.slice(0, 240)}`);
    }

    const createdConv = createRes.json?.conversation ?? createRes.json;
    const sessionId = typeof createdConv?.id === "string" ? createdConv.id.trim() : "";
    if (!sessionId) {
      throw makeRpcError("AGY_AUTH_OR_LS_ERROR", "AGY CreateConversation 未返回有效的 conversation.id");
    }

    // 运行期不立即归档（避免触发 AGY cancel 执行），待确认结算后再由宿主唤醒入口自动归档
    return { sessionId, projectId, archived: false };
  }

  async function sendTurn(params = {}) {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
    const prompt = typeof params.prompt === "string" ? params.prompt : "";
    const model = typeof params.model === "string" ? params.model.trim() : "";
    if (!sessionId) throw makeRpcError("INVALID_PARAMS", "agy/send_turn 缺少 sessionId");
    if (!prompt.trim()) throw makeRpcError("INVALID_PARAMS", "agy/send_turn 缺少非空 prompt");
    const promptBytes = Buffer.byteLength(prompt, "utf8");
    if (promptBytes > maxPromptBytes) {
      throw makeRpcError(
        "AGY_PROMPT_TOO_LARGE",
        `AGY 续聊正文长度 (${promptBytes} 字节) 超出单次传递上限 (${maxPromptBytes} 字节)；请精简正文或分拆任务`,
      );
    }

    // 新一轮不能继承旧一轮的后台等待信号。
    await registry.clearStopState(sessionId).catch(() => {});

    // 续聊前先解除已归档状态（确保宿主演进模型推理不被归档拦截），不阻塞后续发送
    try {
      const unarchRes = await callConvRpc("UpdateConversation", {
        conversationId: sessionId,
        annotations: { archived: false },
      });
      if (!unarchRes?.ok) {
        logger?.warn?.("agy-unarchive-failed", { sessionId, status: unarchRes?.status });
      }
    } catch (err) {
      logger?.warn?.("agy-unarchive-error", { sessionId, error: String(err?.message ?? err) });
    }

    try {
      await bucketSender.send({
        conversationId: sessionId,
        content: prompt,
        ...(model ? { model } : {}),
        envOverride: { ...effectiveEnv, TWR_WAKE_AS_USER: "1" },
      });
    } catch (err) {
      throw makeRpcError("AGY_SEND_FAILED", `AGY agentapi send-message 续聊失败：${String(err?.message ?? err)}`);
    }

    return { sessionId, archived: false };
  }

  async function archiveSession(params = {}) {
    const sessionId = typeof params === "string" ? params.trim() : (typeof params?.sessionId === "string" ? params.sessionId.trim() : "");
    if (!sessionId) throw makeRpcError("INVALID_PARAMS", "agy/archive_session 缺少 sessionId");
    const updRes = await callConvRpc("UpdateConversation", {
      conversationId: sessionId,
      annotations: { archived: true },
    });
    if (!updRes?.ok) {
      logger?.warn?.("agy-archive-failed", { sessionId, status: updRes?.status });
      return { sessionId, archived: false };
    }
    return { sessionId, archived: true };
  }

  async function readTranscriptSummary(sessionId, includeLastReply) {
    const logsDir = path.join(effectiveAppData, "brain", sessionId, ".system_generated", "logs");
    const compactPath = path.join(logsDir, "transcript.jsonl");
    const fullPath = path.join(logsDir, "transcript_full.jsonl");
    let raw = "";
    try {
      raw = await fsp.readFile(compactPath, "utf8");
    } catch {
      return { stepCount: 0, assistantCount: 0, lastActivity: "", lastReplyPreview: undefined, lastReplyFull: undefined, lastReplyTruncated: false };
    }
    const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
    let assistantCount = 0;
    let lastAssistantIdx = -1;
    let lastAssistantObj = null;
    let lastActivity = "";

    for (let i = 0; i < lines.length; i++) {
      let obj;
      try { obj = JSON.parse(lines[i]); } catch { continue; }
      const activity = extractLastActivityFromLine(obj);
      if (activity) lastActivity = activity;
      if (isAssistantTranscriptLine(obj)) {
        assistantCount += 1;
        lastAssistantIdx = i;
        lastAssistantObj = obj;
      }
    }

    let lastReplyPreview;
    let lastReplyFull;
    let lastReplyTruncated = false;

    if (lastAssistantObj) {
      let fullContent = lastAssistantObj.content;
      const truncatedFields = Array.isArray(lastAssistantObj.truncated_fields) ? lastAssistantObj.truncated_fields : [];
      if (includeLastReply && truncatedFields.includes("content") && lastAssistantIdx >= 0) {
        try {
          const fullRaw = await fsp.readFile(fullPath, "utf8");
          const fullLines = fullRaw.split("\n").map((l) => l.trim()).filter(Boolean);
          if (fullLines[lastAssistantIdx]) {
            const fullObj = JSON.parse(fullLines[lastAssistantIdx]);
            if (typeof fullObj?.content === "string" && fullObj.content.trim()) {
              fullContent = fullObj.content;
            }
          }
        } catch {}
      }
      lastReplyPreview = sanitizePreviewBytes(fullContent, DEFAULT_PREVIEW_BYTES);
      if (includeLastReply) {
        const sliced = truncateUtf8Bytes(fullContent, DEFAULT_MAX_REPLY_BYTES, "\n...[内容过长已截断]");
        lastReplyFull = sliced.text;
        lastReplyTruncated = sliced.truncated;
      }
    }

    return {
      stepCount: lines.length,
      assistantCount,
      lastActivity,
      lastReplyPreview,
      lastReplyFull,
      lastReplyTruncated,
    };
  }

  async function hasPendingBackgroundTasks(sessionId) {
    const stopState = await registry.readStopState(sessionId).catch(() => null);
    if (stopState?.fullyIdle !== false || !Number.isFinite(stopState.updatedAtMs) ||
      !(nowFn() - stopState.updatedAtMs <= effectiveStopIdleGraceMs)) return false;

    const member = await registry.lookupMemberByConvId(sessionId).catch(() => null);
    if (!member || member.active === false) return false;
    // 有轮次标识时须一致；兼容未登记这些字段的旧成员记录。
    return ["attemptId", "turnSeq"].every((key) =>
      stopState[key] == null || member[key] == null || stopState[key] === member[key]);
  }

  async function sessionStatus(params = {}) {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId.trim() : "";
    const includeLastReply = Boolean(params.includeLastReply);
    if (!sessionId) throw makeRpcError("INVALID_PARAMS", "agy/session_status 缺少 sessionId");

    const [getRes, transcript] = await Promise.all([
      callConvRpc("GetConversation", { conversationId: sessionId }).catch((err) => ({ ok: false, error: err })),
      readTranscriptSummary(sessionId, includeLastReply),
    ]);

    if (getRes?.status === 404) {
      return {
        exists: false,
        sessionId,
        runState: "MISSING",
        running: false,
        stepCount: transcript.stepCount,
        assistantCount: transcript.assistantCount,
      };
    }
    if (!getRes?.ok) {
      throw makeRpcError("AGY_AUTH_OR_LS_ERROR", `查询 AGY 会话状态失败：${String(getRes?.error?.message ?? getRes?.text ?? getRes?.status)}`);
    }
    const conv = getRes.json?.conversation ?? getRes.json;
    const rawRunState = typeof conv?.state?.runState === "string" ? conv.state.runState.trim() : "";
    const backgroundTasksPending = rawRunState === "RUN_STATE_IDLE" && await hasPendingBackgroundTasks(sessionId);
    // Runner 同时校验 runState 与 running，不能只覆盖其中之一。
    const runState = backgroundTasksPending ? "RUN_STATE_RUNNING" : rawRunState || "UNKNOWN";
    let running = null;
    if (runState === "RUN_STATE_RUNNING" || runState === "RUN_STATE_CANCELLING") {
      running = true;
    } else if (runState === "RUN_STATE_IDLE") {
      running = false;
    }
    const title = conv?.annotations?.title || conv?.state?.summary || "";
    const updateMs = conv?.state?.updateTime ? Date.parse(conv.state.updateTime) : undefined;

    return {
      exists: true,
      sessionId,
      runState,
      ...(running !== null ? { running } : {}),
      ...(backgroundTasksPending ? { backgroundTasksPending: true } : {}),
      stepCount: transcript.stepCount,
      assistantCount: transcript.assistantCount,
      lastActivity: transcript.lastActivity,
      title,
      ...(Number.isFinite(updateMs) ? { updatedAtMs: updateMs } : {}),
      ...(transcript.lastReplyPreview !== undefined ? { lastReplyPreview: transcript.lastReplyPreview } : {}),
      ...(includeLastReply && transcript.lastReplyFull !== undefined
        ? { lastReplyFull: transcript.lastReplyFull, lastReplyTruncated: transcript.lastReplyTruncated }
        : {}),
    };
  }

  return {
    "agy/list_models": listModels,
    "agy/create_session": createSession,
    "agy/send_turn": sendTurn,
    "agy/session_status": sessionStatus,
    "agy/archive_session": archiveSession,
  };
}

function extractAgySessionId(rawKey) {
  if (typeof rawKey !== "string") return "";
  const trimmed = rawKey.trim();
  if (!trimmed.startsWith("agy:")) return "";
  return trimmed.slice(4).trim();
}

/**
 * 归档确认结算的 AGY 成员会话；保留未交卷的受管会话，不触碰非停写事件或主 Lead 对话。
 */
export async function archiveSettledAgySessions(event = {}, { archiveFn, logger } = {}) {
  if (!event || typeof event !== "object" || typeof archiveFn !== "function") return [];
  const leadConvId = typeof event.conversationId === "string" ? event.conversationId.trim() : "";
  const candidates = new Set();

  if (event.event === "twr-attempt-settled" && event.settlement?.unobserved !== true) {
    if (event.settlement?.code === "NO_SUBMISSION" || event.settlement?.submitted === false || event.submitted === false) return [];
    const sid = extractAgySessionId(event.sessionKey);
    if (sid) candidates.add(sid);
  } else if (event.event === "agent-batch-settled" && Array.isArray(event.results)) {
    for (const r of event.results) {
      if (!r || typeof r !== "object") continue;
      if (r.confirmedStopped === false) continue;
      if (r.status !== "done" && r.status !== "failed" && r.status !== "cancelled") continue;
      let sid = extractAgySessionId(r.sessionKey);
      if (!sid && r.platform === "agy" && typeof r.hostSessionId === "string" && r.hostSessionId.trim()) {
        sid = r.hostSessionId.trim();
      }
      if (sid) candidates.add(sid);
    }
  } else {
    return [];
  }

  if (leadConvId) candidates.delete(leadConvId);
  const archived = [];
  for (const sid of candidates) {
    try {
      const res = await archiveFn(sid);
      if (res === true || res?.archived === true || res?.ok === true) {
        archived.push(sid);
      }
    } catch (err) {
      logger?.warn?.("agy-settled-archive-error", { sessionId: sid, error: String(err?.message ?? err) });
    }
  }
  return archived;
}

/**
 * 将单条短连接 NDJSON RPC 绑定到 Socket / 内存双工流（一连接一请求）。
 */
export function attachRpcConnection({
  socket,
  handlers = {},
  maxFrameBytes = DEFAULT_MAX_RPC_FRAME_BYTES,
  onClose,
} = {}) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let pendingBytes = 0;
  let handled = false;
  let closed = false;

  function sendAndClose(payload) {
    if (socket.destroyed) return;
    const text = JSON.stringify(payload) + "\n";
    try {
      socket.end(text);
    } catch {
      try { socket.destroy(); } catch {}
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    try { decoder.end(); } catch {}
    if (!socket.destroyed) {
      try { socket.destroy(); } catch {}
    }
    onClose?.();
  }

  socket.on("close", close);
  socket.on("error", close);
  socket.on("data", (chunk) => {
    if (handled || closed) return;
    const piece = typeof chunk === "string" ? chunk : decoder.write(chunk);
    pending += piece;
    pendingBytes += Buffer.byteLength(piece, "utf8");
    if (!pending.includes("\n")) {
      if (pendingBytes > maxFrameBytes) {
        handled = true;
        sendAndClose({ reqId: null, ok: false, error: { code: "FRAME_TOO_LARGE", message: "请求帧超出 4 MiB 上限" } });
      }
      return;
    }
    const nl = pending.indexOf("\n");
    const rawLine = pending.slice(0, nl);
    handled = true;
    if (Buffer.byteLength(rawLine, "utf8") > maxFrameBytes) {
      sendAndClose({ reqId: null, ok: false, error: { code: "FRAME_TOO_LARGE", message: "请求帧超出 4 MiB 上限" } });
      return;
    }
    let msg;
    try {
      msg = JSON.parse(rawLine.trim());
    } catch {
      sendAndClose({ reqId: null, ok: false, error: { code: "PARSE_ERROR", message: "请求不是合法 JSON" } });
      return;
    }
    const reqId = typeof msg?.reqId === "string" ? msg.reqId : null;
    const method = typeof msg?.method === "string" ? msg.method : "";
    const handler = handlers?.[method];
    if (!reqId || !method || typeof handler !== "function") {
      sendAndClose({
        reqId,
        ok: false,
        error: { code: "METHOD_NOT_FOUND", message: `未知或非法的 RPC 方法：${method || "-"}` },
      });
      return;
    }
    Promise.resolve()
      .then(() => handler(msg.params ?? {}))
      .then(
        (result) => sendAndClose({ reqId, ok: true, result }),
        (err) =>
          sendAndClose({
            reqId,
            ok: false,
            error: {
              code: typeof err?.code === "string" ? err.code : "RPC_HANDLER_ERROR",
              message: String(err?.message ?? err),
            },
          }),
      );
  });

  return { close };
}

/**
 * 创建短连接一请求一响应 NDJSON Unix Socket RPC 服务端（0600，绝不复用 wake.sock）。
 */
export function createRpcServer({
  socketPath = defaultRpcSocketPath(),
  handlers = {},
  maxConnections = 32,
  maxFrameBytes = DEFAULT_MAX_RPC_FRAME_BYTES,
  probeSocket = probeLiveSocket,
  createServerFn = net.createServer,
  logger,
} = {}) {
  if (typeof socketPath !== "string" || !socketPath.trim()) {
    throw new Error("socketPath 必须是非空字符串");
  }
  const targetPath = socketPath.trim();
  if (Buffer.byteLength(targetPath, "utf8") > MACOS_SUN_PATH_SAFE_MAX) {
    throw new Error(`rpc socketPath 字节长度不能超过 ${MACOS_SUN_PATH_SAFE_MAX}：${targetPath}`);
  }

  let server = null;
  let ownedInode = null;
  let closed = false;
  const activeHandles = new Set();

  async function start() {
    if (closed) throw new Error("RPC 服务端已关闭");
    await fsp.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });
    let existed = false;
    try {
      await fsp.lstat(targetPath);
      existed = true;
    } catch {}

    if (existed) {
      const probe = await probeSocket(targetPath);
      if (probe.alive) {
        logger?.warn?.("rpc-socket-already-alive", targetPath);
        return { listening: false, skipped: true, socketPath: targetPath };
      }
      if (probe.code === "ETIMEDOUT") {
        throw new Error(`检测到既有 RPC Socket 探活超时：${targetPath}`);
      }
      if (probe.code === "EPERM" || probe.code === "EACCES") {
        throw new Error(`探测既有 RPC Socket 权限被拒（${probe.code}）：${targetPath}`);
      }
      if (probe.code === "ECONNREFUSED" || probe.code === "ENOENT" || probe.code === "ENOTSOCK") {
        await fsp.unlink(targetPath).catch(() => {});
      }
    }

    server = createServerFn((socket) => {
      if (closed || activeHandles.size >= maxConnections) {
        socket.destroy();
        return;
      }
      const handle = attachRpcConnection({
        socket,
        handlers,
        maxFrameBytes,
        onClose: () => activeHandles.delete(handle),
      });
      activeHandles.add(handle);
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(targetPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (err) => {
      logger?.warn?.("rpc-server-error", String(err?.message ?? err));
    });
    await fsp.chmod(targetPath, 0o600);
    const st = await fsp.lstat(targetPath);
    ownedInode = { dev: st.dev, ino: st.ino };
    return { listening: true, skipped: false, socketPath: targetPath };
  }

  async function close() {
    if (closed) return;
    closed = true;
    const activeServer = server;
    server = null;
    for (const handle of [...activeHandles]) {
      handle.close();
    }
    activeHandles.clear();
    if (activeServer) {
      await new Promise((resolve) => activeServer.close(() => resolve()));
    }
    if (ownedInode) {
      const expected = ownedInode;
      ownedInode = null;
      try {
        const cur = await fsp.lstat(targetPath);
        if (cur.dev === expected.dev && cur.ino === expected.ino) {
          await fsp.unlink(targetPath);
        }
      } catch {}
    }
  }

  return { start, close, socketPath: targetPath };
}

/**
 * 读取并过滤当前主会话成员快照，受控并发合并 running AGY 实时步数与最后动态，计算 ETag。
 */
export function createMembersApiHandler({
  panelSessionsPath,
  rpcHandlers,
  logger,
  env = process.env,
} = {}) {
  const targetPath = panelSessionsPath || defaultPanelSessionsPath(env);
  const queryStatusFn =
    typeof rpcHandlers?.["agy/session_status"] === "function"
      ? rpcHandlers["agy/session_status"]
      : typeof rpcHandlers?.["agy/get_session_state"] === "function"
        ? rpcHandlers["agy/get_session_state"]
        : null;

  async function mapWithConcurrency(items, limit, worker) {
    const out = new Array(items.length);
    let idx = 0;
    const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, async () => {
      while (true) {
        const cur = idx++;
        if (cur >= items.length) return;
        out[cur] = await worker(items[cur], cur);
      }
    });
    await Promise.all(workers);
    return out;
  }

  return async function handleMembersRequest(query = {}) {
    const convId = typeof query?.conversationId === "string" ? query.conversationId.trim() : "";
    if (!convId) {
      return { ok: true, conversationId: null, unchanged: false, etag: "empty", members: [] };
    }

    let rawSessions = {};
    try {
      const raw = await fsp.readFile(targetPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed?.sessions && typeof parsed.sessions === "object" && !Array.isArray(parsed.sessions)) {
        rawSessions = parsed.sessions;
      }
    } catch (err) {
      if (err?.code !== "ENOENT") {
        logger?.debug?.("panel-sessions-read-error", String(err?.message ?? err));
      }
    }

    const scoped = Object.values(rawSessions).filter(
      (item) => item && typeof item === "object" && item.leadConversationId === convId,
    );

    const taskSummaryCache = new Map();
    async function loadTaskBoardSummary(projectRoot, taskId) {
      if (!projectRoot || !taskId) return null;
      const cacheKey = `${projectRoot}::${taskId}`;
      if (taskSummaryCache.has(cacheKey)) return taskSummaryCache.get(cacheKey);
      let summary = null;
      try {
        const res = await readTask(projectRoot, taskId);
        if (res?.task) summary = await projectBoard(res.task);
      } catch {}
      taskSummaryCache.set(cacheKey, summary);
      return summary;
    }

    const nowMs = Date.now();
    const enriched = await mapWithConcurrency(scoped, 4, async (item) => {
      let stepCount = typeof item.stepCount === "number" ? item.stepCount : undefined;
      let lastActivity = typeof item.lastActivity === "string" ? sanitizePreviewBytes(item.lastActivity, 160) : "";
      let runState = item.runState;
      const boardSummary =
        item.projectRoot && item.taskId ? await loadTaskBoardSummary(item.projectRoot, item.taskId) : null;

      if (item.platform === "agy" && item.status === "running" && item.sessionId && queryStatusFn) {
        try {
          const live = await queryStatusFn({ sessionId: item.sessionId, includeLastReply: false });
          if (live && typeof live === "object") {
            if (typeof live.stepCount === "number") stepCount = live.stepCount;
            if (typeof live.lastActivity === "string" && live.lastActivity.trim()) {
              lastActivity = sanitizePreviewBytes(live.lastActivity, 160);
            }
            if (typeof live.runState === "string") runState = live.runState;
          }
        } catch {}
      }

      const startedAtMs = item.startedAt ? Date.parse(item.startedAt) : NaN;
      const settledAtMs = item.settledAt ? Date.parse(item.settledAt) : NaN;
      let elapsedSec;
      if (typeof item.elapsedSec === "number" && Number.isFinite(item.elapsedSec)) {
        elapsedSec = item.elapsedSec;
      } else if (Number.isFinite(startedAtMs)) {
        const endMs = item.status !== "running" && Number.isFinite(settledAtMs) ? settledAtMs : nowMs;
        elapsedSec = Math.max(0, Math.round((endMs - startedAtMs) / 1000));
      }

      return {
        sessionId: item.sessionId || "",
        platform: item.platform === "agy" ? "agy" : "dsh",
        mode: item.mode === "managed" || item.mode === "twr" ? "managed" : "direct",
        status: typeof item.status === "string" ? item.status : "running",
        title: typeof item.title === "string" ? cleanText(item.title, 140) : "",
        model: typeof item.model === "string" ? cleanText(item.model, 80) : "",
        ...(item.batchId ? { batchId: String(item.batchId) } : {}),
        ...(item.taskId || item.task ? { taskId: String(item.taskId || item.task) } : {}),
        ...(item.unitId ? { unitId: String(item.unitId) } : {}),
        ...(item.reviewId ? { reviewId: String(item.reviewId) } : {}),
        ...(item.attemptId ? { attemptId: String(item.attemptId) } : {}),
        ...(item.station ? { station: String(item.station) } : {}),
        ...(item.role ? { role: String(item.role) } : {}),
        ...(boardSummary
          ? {
              taskSummary: {
                taskId: boardSummary.taskId,
                revision: boardSummary.revision,
                taskCompleted: boardSummary.taskCompleted,
                totalUnits: boardSummary.rows?.length ?? 0,
              },
            }
          : {}),
        ...(stepCount !== undefined ? { stepCount } : {}),
        ...(elapsedSec !== undefined ? { elapsedSec } : {}),
        ...(runState ? { runState } : {}),
        ...(lastActivity ? { lastActivity } : {}),
        ...(item.lastReplyPreview ? { lastReplyPreview: sanitizePreviewBytes(item.lastReplyPreview, 320) } : {}),
        ...(item.error ? { error: sanitizePreviewBytes(item.error, 200) } : {}),
        ...(item.startedAt ? { startedAt: item.startedAt } : {}),
        ...(item.settledAt ? { settledAt: item.settledAt } : {}),
      };
    });

    enriched.sort((a, b) => {
      const aRun = a.status === "running" ? 0 : 1;
      const bRun = b.status === "running" ? 0 : 1;
      if (aRun !== bRun) return aRun - bRun;
      const aTime = String(a.settledAt || a.startedAt || "");
      const bTime = String(b.settledAt || b.startedAt || "");
      const cmp = bTime.localeCompare(aTime);
      if (cmp !== 0) return cmp;
      return String(a.sessionId).localeCompare(String(b.sessionId));
    });

    const etag = crypto
      .createHash("sha256")
      .update(JSON.stringify(enriched))
      .digest("hex")
      .slice(0, 32);

    if (typeof query?.etag === "string" && query.etag && query.etag === etag) {
      return { ok: true, conversationId: convId, unchanged: true, etag };
    }
    return { ok: true, conversationId: convId, unchanged: false, etag, members: enriched };
  };
}

/**
 * 统一只读实时观战时间线查询接口（支持 AGY transcript 与 DSH 脱敏观测流），严格校验主对话归属。
 */
export function createMemberStreamApiHandler({
  panelSessionsPath,
  streamsDir,
  appDataDir,
  rpcHandlers,
  logger,
  env = process.env,
} = {}) {
  const targetPanelPath = panelSessionsPath || defaultPanelSessionsPath(env);
  const targetStreamsDir = streamsDir || defaultStreamsDir(env);
  const effectiveAppData =
    (typeof appDataDir === "string" && appDataDir.trim()) ||
    env?.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
    path.join(resolveHomeDir(env), ".gemini", "antigravity");
  const queryStatusFn =
    typeof rpcHandlers?.["agy/session_status"] === "function"
      ? rpcHandlers["agy/session_status"]
      : typeof rpcHandlers?.["agy/get_session_state"] === "function"
        ? rpcHandlers["agy/get_session_state"]
        : null;

  const MAX_TIMELINE_EVENTS = 200;
  const MAX_FIELD_BYTES = 8192;
  const MAX_TOOL_TEXT_BYTES = 2048;

  function redactKeepNewlines(text, maxBytes = MAX_FIELD_BYTES) {
    if (typeof text !== "string" || !text) return "";
    const redacted = redactSecrets(text);
    return truncateUtf8Bytes(redacted, maxBytes, "\n...[已截断]").text;
  }

  function safeParseTimeMs(isoOrNum) {
    if (typeof isoOrNum === "number" && Number.isFinite(isoOrNum)) return isoOrNum;
    if (typeof isoOrNum === "string" && isoOrNum.trim()) {
      const parsed = Date.parse(isoOrNum);
      if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
  }

  async function buildAgyTimeline(sessionId) {
    const logsDir = path.join(effectiveAppData, "brain", sessionId, ".system_generated", "logs");
    const compactPath = path.join(logsDir, "transcript.jsonl");
    const fullPath = path.join(logsDir, "transcript_full.jsonl");
    let raw = "";
    try {
      raw = await fsp.readFile(compactPath, "utf8");
    } catch {
      return { events: [], usage: null };
    }
    const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
    let fullLines = null;
    async function loadFullLine(idx) {
      if (fullLines === null) {
        try {
          const fullRaw = await fsp.readFile(fullPath, "utf8");
          fullLines = fullRaw.split("\n").map((l) => l.trim()).filter(Boolean);
        } catch {
          fullLines = [];
        }
      }
      if (!fullLines[idx]) return null;
      try {
        return JSON.parse(fullLines[idx]);
      } catch {
        return null;
      }
    }

    const events = [];
    let usage = null;

    for (let i = 0; i < lines.length; i++) {
      let obj;
      try { obj = JSON.parse(lines[i]); } catch { continue; }
      const ts = safeParseTimeMs(obj.created_at);
      const src = obj.source;
      const type = obj.type;

      if (src === "SYSTEM" && type === "CHECKPOINT") {
        if (typeof obj.input_tokens === "number" || typeof obj.output_tokens === "number") {
          usage = {
            inputTokens: typeof obj.input_tokens === "number" ? obj.input_tokens : 0,
            cacheReadTokens: typeof obj.cache_read_tokens === "number" ? obj.cache_read_tokens : 0,
            outputTokens: typeof obj.output_tokens === "number" ? obj.output_tokens : 0,
          };
        }
        continue;
      }

      if ((src === "USER_EXPLICIT" && type === "USER_INPUT") || obj.role === "user") {
        const text = typeof obj.content === "string" ? redactKeepNewlines(obj.content, MAX_FIELD_BYTES) : "";
        if (text) events.push({ kind: "prompt", text, ...(ts !== undefined ? { ts } : {}) });
        continue;
      }

      if (src === "SYSTEM" && type === "ERROR_MESSAGE") {
        const errText = redactKeepNewlines(String(obj.error || obj.content || "执行出错"), 2048);
        events.push({ kind: "error", text: errText, ...(ts !== undefined ? { ts } : {}) });
        continue;
      }

      if ((src === "MODEL" && type === "PLANNER_RESPONSE") || obj.role === "assistant") {
        const trunc = Array.isArray(obj.truncated_fields) ? obj.truncated_fields : [];
        let fullObj = null;
        if (trunc.includes("content") || trunc.includes("thinking")) {
          fullObj = await loadFullLine(i);
        }
        if (typeof obj.input_tokens === "number" || typeof obj.output_tokens === "number") {
          usage = {
            inputTokens: typeof obj.input_tokens === "number" ? obj.input_tokens : 0,
            cacheReadTokens: typeof obj.cache_read_tokens === "number" ? obj.cache_read_tokens : 0,
            outputTokens: typeof obj.output_tokens === "number" ? obj.output_tokens : 0,
          };
        }
        const thinkingText = typeof (fullObj?.thinking ?? obj.thinking) === "string"
          ? redactKeepNewlines(fullObj?.thinking ?? obj.thinking, MAX_FIELD_BYTES)
          : "";
        if (thinkingText.trim()) {
          events.push({ kind: "thought", text: thinkingText, ...(ts !== undefined ? { ts } : {}) });
        }
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            if (!tc || typeof tc !== "object") continue;
            const rawArgs = typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args ?? {});
            events.push({
              kind: "tool",
              name: String(tc.name || "tool"),
              status: "done",
              input: redactKeepNewlines(rawArgs, MAX_TOOL_TEXT_BYTES),
              output: "",
              ...(ts !== undefined ? { ts } : {}),
            });
          }
        }
        const bodyText = typeof (fullObj?.content ?? obj.content) === "string"
          ? redactKeepNewlines(fullObj?.content ?? obj.content, MAX_FIELD_BYTES)
          : "";
        if (bodyText.trim()) {
          events.push({ kind: "assistant", text: bodyText, ...(ts !== undefined ? { ts } : {}) });
        }
        continue;
      }

      if (src === "MODEL" && type === "GENERIC" && typeof obj.content === "string" && obj.content.trim()) {
        const outText = redactKeepNewlines(obj.content, MAX_TOOL_TEXT_BYTES);
        let attached = false;
        for (let k = events.length - 1; k >= 0; k--) {
          if (events[k].kind === "tool" && !events[k].output) {
            events[k].output = outText;
            attached = true;
            break;
          }
          if (events[k].kind !== "tool") break;
        }
        if (!attached) {
          events.push({ kind: "tool", name: "工具返回", status: "done", input: "", output: outText, ...(ts !== undefined ? { ts } : {}) });
        }
      }
    }

    return {
      events: events.slice(-MAX_TIMELINE_EVENTS),
      usage,
    };
  }

  async function buildDshTimeline(sessionId) {
    const safeName = `${String(sessionId).replace(/[^a-zA-Z0-9._-]/g, "_")}.jsonl`;
    const filePath = path.join(targetStreamsDir, safeName);
    let raw = "";
    try {
      raw = await fsp.readFile(filePath, "utf8");
    } catch {
      return { events: [], usage: null };
    }
    const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
    const events = [];
    const toolByCallId = new Map();
    let usage = null;

    for (const line of lines) {
      let item;
      try { item = JSON.parse(line); } catch { continue; }
      const ts = typeof item.ts === "number" ? item.ts : undefined;
      const kind = item.kind;

      if (kind === "prompt" && typeof item.text === "string" && item.text.trim()) {
        events.push({ kind: "prompt", text: redactKeepNewlines(item.text, MAX_FIELD_BYTES), ...(ts !== undefined ? { ts } : {}) });
      } else if (kind === "thought" && typeof item.text === "string" && item.text.length > 0) {
        const chunk = redactKeepNewlines(item.text, MAX_FIELD_BYTES);
        const prev = events[events.length - 1];
        if (prev && prev.kind === "thought" && Buffer.byteLength(prev.text + chunk, "utf8") <= MAX_FIELD_BYTES) {
          prev.text = redactKeepNewlines(prev.text + chunk, MAX_FIELD_BYTES);
          if (ts !== undefined) prev.ts = ts;
        } else {
          events.push({ kind: "thought", text: chunk, ...(ts !== undefined ? { ts } : {}) });
        }
      } else if (kind === "assistant" && typeof item.text === "string" && item.text.length > 0) {
        const chunk = redactKeepNewlines(item.text, MAX_FIELD_BYTES);
        const prev = events[events.length - 1];
        if (prev && prev.kind === "assistant" && Buffer.byteLength(prev.text + chunk, "utf8") <= MAX_FIELD_BYTES) {
          prev.text = redactKeepNewlines(prev.text + chunk, MAX_FIELD_BYTES);
          if (ts !== undefined) prev.ts = ts;
        } else {
          events.push({ kind: "assistant", text: chunk, ...(ts !== undefined ? { ts } : {}) });
        }
      } else if (kind === "tool_call") {
        const entry = {
          kind: "tool",
          ...(item.callId ? { callId: String(item.callId) } : {}),
          name: String(item.name || "tool"),
          status: String(item.status || "running"),
          input: typeof item.input === "string" ? redactKeepNewlines(item.input, MAX_TOOL_TEXT_BYTES) : "",
          output: "",
          ...(ts !== undefined ? { ts } : {}),
        };
        events.push(entry);
        if (item.callId) toolByCallId.set(String(item.callId), entry);
      } else if (kind === "tool_result") {
        const target = item.callId ? toolByCallId.get(String(item.callId)) : null;
        const outText = typeof item.output === "string" ? redactKeepNewlines(item.output, MAX_TOOL_TEXT_BYTES) : "";
        if (target) {
          target.status = String(item.status || "completed");
          if (outText) target.output = outText;
          if (ts !== undefined) target.ts = ts;
        } else {
          events.push({
            kind: "tool",
            ...(item.callId ? { callId: String(item.callId) } : {}),
            name: String(item.name || "tool"),
            status: String(item.status || "completed"),
            input: "",
            output: outText,
            ...(ts !== undefined ? { ts } : {}),
          });
        }
      } else if (kind === "usage" && typeof item.used === "number") {
        usage = {
          used: item.used,
          ...(typeof item.size === "number" ? { size: item.size } : {}),
        };
      } else if (kind === "status") {
        if (item.status === "failed" && item.error) {
          events.push({ kind: "error", text: redactKeepNewlines(item.error, 2048), ...(ts !== undefined ? { ts } : {}) });
        } else if (item.status === "truncated") {
          events.push({ kind: "status", text: String(item.message || "观测流已截断"), ...(ts !== undefined ? { ts } : {}) });
        } else if (item.status === "done") {
          events.push({ kind: "status", text: "本轮执行已完成", ...(ts !== undefined ? { ts } : {}) });
        }
      }
    }

    return {
      events: events.slice(-MAX_TIMELINE_EVENTS),
      usage,
    };
  }

  return async function handleMemberStreamRequest(query = {}) {
    const convId = typeof query?.conversationId === "string" ? query.conversationId.trim() : "";
    const sid = typeof query?.sessionId === "string" ? query.sessionId.trim() : "";
    if (!convId || !sid || sid.includes("..") || sid.includes("/") || sid.includes("\\")) {
      return { ok: false, code: "INVALID_PARAMS", message: "conversationId 与合法 sessionId 必填" };
    }

    let member = null;
    try {
      const raw = await fsp.readFile(targetPanelPath, "utf8");
      const parsed = JSON.parse(raw);
      member = parsed?.sessions?.[sid] ?? null;
    } catch (err) {
      if (err?.code !== "ENOENT") {
        logger?.debug?.("member-stream-panel-read-error", String(err?.message ?? err));
      }
    }

    if (!member || member.leadConversationId !== convId) {
      return { ok: false, code: "FORBIDDEN", message: "无权查看该成员会话（不属于当前主对话或未登记）" };
    }

    const platform = member.platform === "agy" ? "agy" : "dsh";
    let stepCount = typeof member.stepCount === "number" ? member.stepCount : undefined;
    let lastActivity = typeof member.lastActivity === "string" ? sanitizePreviewBytes(member.lastActivity, 160) : "";
    let runState = member.runState;

    const timelinePromise = platform === "agy" ? buildAgyTimeline(sid) : buildDshTimeline(sid);
    const livePromise =
      platform === "agy" && member.status === "running" && queryStatusFn
        ? queryStatusFn({ sessionId: sid, includeLastReply: false }).catch(() => null)
        : Promise.resolve(null);

    const [timeline, live] = await Promise.all([timelinePromise, livePromise]);
    if (live && typeof live === "object") {
      if (typeof live.stepCount === "number") stepCount = live.stepCount;
      if (typeof live.lastActivity === "string" && live.lastActivity.trim()) {
        lastActivity = sanitizePreviewBytes(live.lastActivity, 160);
      }
      if (typeof live.runState === "string") runState = live.runState;
    }

    const memberSummary = {
      sessionId: sid,
      platform,
      mode: member.mode === "managed" || member.mode === "twr" ? "managed" : "direct",
      status: typeof member.status === "string" ? member.status : "running",
      title: typeof member.title === "string" ? cleanText(member.title, 140) : "",
      model: typeof member.model === "string" ? cleanText(member.model, 80) : "",
      ...(member.batchId ? { batchId: String(member.batchId) } : {}),
      ...(member.taskId || member.task ? { taskId: String(member.taskId || member.task) } : {}),
      ...(member.unitId ? { unitId: String(member.unitId) } : {}),
      ...(member.reviewId ? { reviewId: String(member.reviewId) } : {}),
      ...(member.station ? { station: String(member.station) } : {}),
      ...(member.role ? { role: String(member.role) } : {}),
      ...(stepCount !== undefined ? { stepCount } : {}),
      ...(runState ? { runState } : {}),
      ...(lastActivity ? { lastActivity } : {}),
      ...(member.error ? { error: sanitizePreviewBytes(member.error, 200) } : {}),
      ...(member.startedAt ? { startedAt: member.startedAt } : {}),
      ...(member.settledAt ? { settledAt: member.settledAt } : {}),
    };

    const payloadCore = {
      member: memberSummary,
      usage: timeline.usage,
      events: timeline.events,
    };
    const etag = crypto
      .createHash("sha256")
      .update(JSON.stringify(payloadCore))
      .digest("hex")
      .slice(0, 32);

    if (typeof query?.etag === "string" && query.etag && query.etag === etag) {
      return { ok: true, conversationId: convId, sessionId: sid, unchanged: true, etag };
    }
    return {
      ok: true,
      conversationId: convId,
      sessionId: sid,
      unchanged: false,
      etag,
      ...payloadCore,
    };
  };
}

/**
 * 动态挂载 sidecar_sdk 提供右侧 AUX_PANE 成员观战 Web UI；仅 ERR_MODULE_NOT_FOUND 静默降级，其他异常记日志绝不拖垮 Socket。
 */
export async function startPanelWebUi({
  importSdkFn = () => import("sidecar_sdk"),
  panelDir = path.dirname(fileURLToPath(import.meta.url)),
  membersHandler,
  memberStreamHandler,
  logger,
  env = process.env,
} = {}) {
  let sdk;
  try {
    sdk = await importSdkFn();
  } catch (err) {
    if (err?.code === "ERR_MODULE_NOT_FOUND" || /Cannot find (?:package|module) ['"]sidecar_sdk['"]/i.test(String(err?.message ?? ""))) {
      return { started: false, reason: "sdk-not-found" };
    }
    logger?.warn?.("panel-webui-sdk-import-failed", String(err?.message ?? err));
    return { started: false, reason: "error", error: String(err?.message ?? err) };
  }

  const SidecarApp = sdk?.SidecarApp;
  const ResponseCtor = sdk?.Response;
  if (typeof SidecarApp !== "function") {
    logger?.warn?.("panel-webui-invalid-sdk", "sidecar_sdk 未导出 SidecarApp");
    return { started: false, reason: "error", error: "invalid sidecar_sdk" };
  }

  try {
    const app = new SidecarApp();
    const handler = membersHandler ?? createMembersApiHandler({ logger, env });
    const streamHandler = memberStreamHandler ?? createMemberStreamApiHandler({ logger, env });
    const makeResponse = (body, contentType) =>
      typeof ResponseCtor === "function"
        ? new ResponseCtor(body, { contentType })
        : { body, contentType };

    app.page("/", () => makeResponse(fs.readFileSync(path.join(panelDir, "panel.html"), "utf8"), "text/html; charset=utf-8"));
    app.api("/panel.css", () => makeResponse(fs.readFileSync(path.join(panelDir, "panel.css"), "utf8"), "text/css; charset=utf-8"), "GET");
    app.api("/panel.js", () => makeResponse(fs.readFileSync(path.join(panelDir, "panel.js"), "utf8"), "application/javascript; charset=utf-8"), "GET");
    app.api("/api/twr/members", async (data = {}) => {
      const conv = (typeof data.conversationId === "string" && data.conversationId.trim())
        || (typeof app.config?.conversationId === "string" ? app.config.conversationId.trim() : "");
      return handler({ conversationId: conv, etag: typeof data.etag === "string" ? data.etag : "" });
    }, "GET");
    app.api("/api/twr/member-stream", async (data = {}) => {
      const conv = (typeof data.conversationId === "string" && data.conversationId.trim())
        || (typeof app.config?.conversationId === "string" ? app.config.conversationId.trim() : "");
      return streamHandler({
        conversationId: conv,
        sessionId: typeof data.sessionId === "string" ? data.sessionId : "",
        etag: typeof data.etag === "string" ? data.etag : "",
      });
    }, "GET");

    await app.run();
    logger?.info?.("panel-webui-started", { entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE" });
    return {
      started: true,
      app,
      close: () => app.close?.(),
    };
  } catch (err) {
    logger?.warn?.("panel-webui-start-failed", String(err?.message ?? err));
    return { started: false, reason: "error", error: String(err?.message ?? err) };
  }
}

async function runDaemon() {
  const logger = createWakeLogger({ runtimeSettingsPath: defaultRuntimeSettingsPath(process.env) });
  const bucketSender = createBucketedSender({ env: process.env });
  const rpcHandlers = createAgyRpcHandlers({ sender: bucketSender, logger, env: process.env });
  const membersHandler = createMembersApiHandler({ rpcHandlers, logger, env: process.env });
  const memberStreamHandler = createMemberStreamApiHandler({ rpcHandlers, logger, env: process.env });
  let stopped = false;
  let standbyTimer = null;
  let currentWakeSrv = null;
  let currentRpcSrv = null;
  const panelUi = await startPanelWebUi({ membersHandler, memberStreamHandler, logger, env: process.env });

  const dispatchWake = (event) => {
    void archiveSettledAgySessions(event, {
      archiveFn: (sid) => rpcHandlers["agy/archive_session"]({ sessionId: sid }),
      logger,
    });
    const convId = typeof event?.conversationId === "string" ? event.conversationId.trim() : "";
    const taskId = event?.taskId ?? event?.task;
    if (!convId) {
      logger.info("wake-skip-missing-conv", { event: event?.event, taskId });
      return Promise.resolve();
    }
    const { title, content } = formatWakeMessage(event);
    return bucketSender
      .send({ conversationId: convId, title, content, timeoutMs: 15000 })
      .then(() => {
        logger.info("wake-sent", { event: event?.event, taskId, conversationId: convId });
      })
      .catch((err) => {
        logger.warn("wake-send-failed", {
          event: event?.event,
          taskId,
          error: String(err?.message ?? err),
        });
      });
  };

  async function ensureRpcStarted() {
    if (stopped || currentRpcSrv) return;
    const rpcSrv = createRpcServer({ handlers: rpcHandlers, logger });
    const rpcStarted = await rpcSrv.start();
    if (rpcStarted.listening) {
      currentRpcSrv = rpcSrv;
      logger.info("rpc-sidecar-started", rpcStarted);
    }
  }

  async function tryAcquireOrStandby() {
    if (stopped) return;
    const srv = createWakeupServer({ onEvent: dispatchWake, logger });
    const started = await srv.start();
    if (started.listening) {
      currentWakeSrv = srv;
      logger.info("wake-sidecar-started", started);
      await ensureRpcStarted().catch((err) => {
        logger.warn("rpc-sidecar-start-error", String(err?.message ?? err));
      });
      return;
    }
    // 已有活实例占用 Socket：进入低频待命探活循环而不主动 exit 0（防止 restart_policy: always 重启风暴）
    logger.info("wake-sidecar-standby", started);
    standbyTimer = setInterval(async () => {
      if (stopped || currentWakeSrv) {
        clearInterval(standbyTimer);
        standbyTimer = null;
        return;
      }
      try {
        const probe = await probeLiveSocket(srv.socketPath);
        if (probe.alive) return;
        const retrySrv = createWakeupServer({ onEvent: dispatchWake, logger });
        const retryStarted = await retrySrv.start();
        if (retryStarted.listening) {
          currentWakeSrv = retrySrv;
          clearInterval(standbyTimer);
          standbyTimer = null;
          logger.info("wake-sidecar-promoted", retryStarted);
          await ensureRpcStarted().catch((err) => {
            logger.warn("rpc-sidecar-start-error", String(err?.message ?? err));
          });
        }
      } catch (err) {
        logger.warn("wake-standby-probe-error", String(err?.message ?? err));
      }
    }, STANDBY_PROBE_INTERVAL_MS);
  }

  await tryAcquireOrStandby();

  const shutdown = async () => {
    stopped = true;
    if (standbyTimer) {
      clearInterval(standbyTimer);
      standbyTimer = null;
    }
    await Promise.allSettled([currentWakeSrv?.close(), currentRpcSrv?.close(), panelUi?.close?.()]);
    await bucketSender.drain();
    await logger.flush();
  };
  process.on("SIGINT", () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().finally(() => process.exit(0));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runDaemon().catch((err) => {
    process.stderr.write(`twr-wakeup 启动失败：${String(err?.message ?? err)}\n`);
    process.exitCode = 1;
  });
}
