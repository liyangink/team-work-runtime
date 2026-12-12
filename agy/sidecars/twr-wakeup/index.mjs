#!/usr/bin/env node
// 自包含 twr-wakeup Sidecar：监听 Unix Socket，收到事件立即 ACK 后通过 agentapi 唤醒原 AGY 对话。
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MACOS_SUN_PATH_SAFE_MAX = 99;
const DEFAULT_MAX_FRAME_BYTES = 1024 * 1024;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_LOG_ROTATIONS = 3;
const STANDBY_PROBE_INTERVAL_MS = 15000;

export function defaultWakeSocketPath(env = process.env) {
  const custom = env?.TWR_WAKE_SOCKET?.trim();
  return custom || path.join(os.homedir(), ".team-work", "agy-wake.sock");
}

function redactSecrets(text) {
  return String(text).replace(/\b(?:Bearer|token|api[_-]?key|secret|password|csrf)\b[=:\s]+\S+/gi, "[REDACTED]");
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

export function createWakeLogger({
  logDir = process.env.TWR_LOG_DIR || path.join(os.homedir(), ".team-work", "logs"),
  filename = "agy-wakeup.jsonl",
} = {}) {
  const logPath = path.join(logDir, filename);
  let queue = Promise.resolve();

  async function rotateIfNeeded() {
    try {
      const st = await fsp.stat(logPath);
      if (st.size < MAX_LOG_BYTES) return;
      for (let i = MAX_LOG_ROTATIONS; i >= 1; i--) {
        const src = i === 1 ? logPath : `${logPath}.${i - 1}`;
        const dst = `${logPath}.${i}`;
        if (fs.existsSync(src)) await fsp.rename(src, dst).catch(() => {});
      }
    } catch {}
  }

  function write(level, event, detail) {
    const rec = {
      ts: new Date().toISOString(),
      level,
      component: "twr-wakeup",
      event,
      ...(detail !== undefined ? { detail: sanitizeLogValue(detail, "detail") } : {}),
    };
    const line = JSON.stringify(rec) + "\n";
    queue = queue.then(async () => {
      await fsp.mkdir(logDir, { recursive: true, mode: 0o700 });
      await rotateIfNeeded();
      await fsp.appendFile(logPath, line, { encoding: "utf8", mode: 0o600 });
    }).catch(() => {});
  }

  return {
    logPath,
    info: (event, detail) => write("info", event, detail),
    warn: (event, detail) => write("warn", event, detail),
    flush: () => queue,
  };
}

/**
 * 将 Sidecar 收到的唤醒事件格式化为紧凑安全的中文提示与标题。
 */
export function formatWakeMessage(event = {}) {
  const task = cleanText(event.task || "unknown", 64);
  const projectRoot = cleanProjectPath(event.projectRoot || "");
  const kind = event.event;

  if (kind === "wave-settled") {
    const waveId = cleanText(event.waveId || "-", 48);
    const results = Array.isArray(event.results) ? event.results : [];
    const lines = [
      `[TWR 波次结项] 任务「${task}」（波次 ${waveId}）全部成员已结算（共 ${results.length} 名）：`,
    ];
    for (const r of results.slice(0, 12)) {
      const role = cleanText(r?.role || "member", 24);
      const pkg = r?.package ? `@${cleanText(r.package, 32)}` : "";
      const delivered = r?.reported ? "已正式交卷" : "未正式交卷";
      const stop = cleanText(r?.stopReason || "end_turn", 32);
      const errText = r?.error ? `；错误：${cleanText(r.error, 120)}` : "";
      const summary = !r?.reported && r?.fallbackSummary ? `；末段摘要：${cleanText(r.fallbackSummary, 200)}` : "";
      lines.push(`- ${role}${pkg}（${cleanText(r?.key || "-", 32)}）：${delivered}（${stop}）${errText}${summary}`);
    }
    const next = event.nextStatus ?? {};
    const statusText = cleanText(next.status || "unknown", 32);
    const readyHint = next.readyRef ? `，readyRef=${cleanText(next.readyRef, 64)}` : "";
    const pendingCnt = typeof next.pendingDecisionCount === "number" && next.pendingDecisionCount > 0
      ? `，待用户决断卡 ${next.pendingDecisionCount} 张`
      : "";
    lines.push(`当前状态：${statusText}${readyHint}${pendingCnt}。`);
    lines.push(
      projectRoot
        ? `请调用 tw({ args: ["status", "--task", "${task}"], projectRoot: "${projectRoot}" }) 或 tw-dispatch({ task: "${task}", projectRoot: "${projectRoot}" }) 核实结果并推进下一阶段。`
        : `请核实任务「${task}」结果并继续推进下一阶段。`,
    );
    return {
      title: `TWR 波次结项 #${task}`,
      content: lines.join("\n"),
    };
  }

  if (kind === "wave-stall-warning") {
    const key = cleanText(event.key || "-", 32);
    const role = cleanText(event.role || "member", 24);
    const pkg = event.package ? `@${cleanText(event.package, 32)}` : "";
    const idleSec = typeof event.idleSec === "number" ? event.idleSec : 0;
    const action = event.currentAction ? `，最后动作：${cleanText(event.currentAction, 80)}` : "";
    const lines = [
      `[TWR 静默告警] 任务「${task}」成员 ${role}${pkg}（${key}）已静默约 ${idleSec} 秒无新事件${action}。`,
      projectRoot
        ? `请调用一次只读 tw-progress({ task: "${task}", projectRoot: "${projectRoot}" }) 核查是否在运行、等待确认或卡死。`
        : `请调用只读 tw-progress 排查该成员是否卡顿。`,
    ];
    return {
      title: `TWR 成员静默告警 #${task}`,
      content: lines.join("\n"),
    };
  }

  if (kind === "mcp-restarted-interrupted") {
    const keys = Array.isArray(event.keys) ? event.keys.map((k) => cleanText(k?.key ?? String(k), 32)) : [];
    const lines = [
      `[TWR 连接中断提示] MCP 服务重启后检测到任务「${task}」仍有遗留在途派单（${keys.join("、") || "-"}）可能因原连接断开而被中止。`,
      projectRoot
        ? `请调用 tw-dispatch({ task: "${task}", projectRoot: "${projectRoot}" }) 执行 wait-inflight 对账并根据提示执行 recover。`
        : `请立即对账原会话与磁盘现场后决定恢复。`,
    ];
    return {
      title: `TWR 重启对账提示 #${task}`,
      content: lines.join("\n"),
    };
  }

  return {
    title: `TWR 事件通知 #${task}`,
    content: `[TWR 通知] 任务「${task}」收到事件 ${cleanText(String(kind || "unknown"), 48)}，请检查任务状态。`,
  };
}

/**
 * 构造 agentapi send-message 精确命令行：
 * M0.1 实测固化：ANTIGRAVITY_AGENTAPI_EXE 指向 language_server 本体，首参必须为 "agentapi"。
 */
export function buildAgentApiInvocation({ conversationId, title, content, env = process.env }) {
  const flags = [];
  if (typeof title === "string" && title.trim()) {
    flags.push(`--title=${title.trim()}`);
  }
  if (env?.TWR_WAKE_AS_USER === "1") {
    flags.push("--as-user");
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

    server = net.createServer((socket) => {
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

async function runDaemon() {
  const logger = createWakeLogger();
  let sendQueue = Promise.resolve();
  let stopped = false;
  let standbyTimer = null;
  let currentSrv = null;

  const dispatchWake = (event) => {
    const convId = typeof event?.conversationId === "string" ? event.conversationId.trim() : "";
    if (!convId) {
      logger.info("wake-skip-missing-conv", { event: event?.event, task: event?.task });
      return Promise.resolve();
    }
    const { title, content } = formatWakeMessage(event);
    const { command, args } = buildAgentApiInvocation({ conversationId: convId, title, content });

    sendQueue = sendQueue
      .catch(() => {})
      .then(async () => {
        await execFileAsync(command, args, { timeout: 15000 });
        logger.info("wake-sent", { event: event?.event, task: event?.task, conversationId: convId });
      })
      .catch((err) => {
        logger.warn("wake-send-failed", {
          event: event?.event,
          task: event?.task,
          error: String(err?.message ?? err),
        });
      });
    return sendQueue;
  };

  async function tryAcquireOrStandby() {
    if (stopped) return;
    const srv = createWakeupServer({ onEvent: dispatchWake, logger });
    const started = await srv.start();
    if (started.listening) {
      currentSrv = srv;
      logger.info("wake-sidecar-started", started);
      return;
    }
    // 已有活实例占用 Socket：进入低频待命探活循环而不主动 exit 0（防止 restart_policy: always 重启风暴）
    logger.info("wake-sidecar-standby", started);
    standbyTimer = setInterval(async () => {
      if (stopped || currentSrv) {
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
          currentSrv = retrySrv;
          clearInterval(standbyTimer);
          standbyTimer = null;
          logger.info("wake-sidecar-promoted", retryStarted);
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
    await currentSrv?.close();
    await sendQueue;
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
