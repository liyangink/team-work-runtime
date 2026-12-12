import net from "node:net";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

const MACOS_SUN_PATH_SAFE_MAX = 99;
const DEFAULT_RETRY_DELAYS = [150, 400, 900];
const MAX_ACK_FRAME_BYTES = 256 * 1024;

/**
 * 返回 AGY Sidecar 唤醒 Unix Socket 默认路径（避开长路径截断风险，与 Sidecar 两端统一推导）。
 */
export function defaultWakeSocketPath(env = process.env) {
  const custom = env?.TWR_WAKE_SOCKET?.trim();
  return custom || path.join(os.homedir(), ".team-work", "agy-wake.sock");
}

function connectWakeSocket(socketPath, timeoutMs) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      reject(new Error(`连接唤醒 Socket 超时：${socketPath}`));
    }, timeoutMs);
    sock.once("connect", () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function sanitizeWakeString(text, maxLen = 200) {
  if (typeof text !== "string") return "";
  const redacted = text
    .replace(/\b(?:Bearer|token|api[_-]?key|secret|password|csrf)\b[=:\s]+\S+/gi, "[REDACTED]")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim();
  return redacted.length > maxLen ? redacted.slice(0, maxLen - 3) + "..." : redacted;
}

function sanitizeEventForWake(event) {
  if (!event || typeof event !== "object") return event;
  const copy = { ...event };
  if (typeof copy.currentAction === "string") {
    copy.currentAction = sanitizeWakeString(copy.currentAction, 120);
  }
  if (Array.isArray(copy.results)) {
    copy.results = copy.results.map((r) => {
      if (!r || typeof r !== "object") return r;
      const next = { ...r };
      if (typeof next.error === "string") {
        next.error = sanitizeWakeString(next.error, 160);
      }
      if (typeof next.fallbackSummary === "string") {
        next.fallbackSummary = sanitizeWakeString(next.fallbackSummary, 200);
      }
      return next;
    });
  }
  return copy;
}

function sendAndWaitAck(stream, line, ackTimeoutMs) {
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder("utf8");
    let buf = "";
    let bufBytes = 0;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      stream.off?.("data", onData);
      stream.off?.("close", onClosed);
      stream.off?.("end", onClosed);
      stream.off?.("error", onError);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { stream.destroy?.(); } catch {}
      reject(err);
    };

    const succeed = (ackPayload) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { stream.end?.(); } catch {}
      resolve(ackPayload);
    };

    const onData = (chunk) => {
      const piece = typeof chunk === "string" ? chunk : decoder.write(chunk);
      buf += piece;
      bufBytes += Buffer.byteLength(piece, "utf8");
      if (!buf.includes("\n") && bufBytes > MAX_ACK_FRAME_BYTES) {
        fail(new Error("唤醒对端 ACK 帧超出长度上限"));
        return;
      }
      const nl = buf.indexOf("\n");
      if (nl === -1) return;
      const firstLine = buf.slice(0, nl).trim();
      try {
        const parsed = JSON.parse(firstLine);
        if (parsed && parsed.ack === true) {
          succeed(parsed);
        } else {
          fail(new Error(`唤醒对端拒绝 ACK：${firstLine.slice(0, 80)}`));
        }
      } catch {
        fail(new Error(`唤醒对端 ACK 非法 JSON：${firstLine.slice(0, 80)}`));
      }
    };

    const onClosed = () => {
      fail(new Error("未收到 ACK 前唤醒连接已关闭"));
    };

    const onError = (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    };

    timer = setTimeout(() => {
      fail(new Error(`等待唤醒 ACK 超时（${ackTimeoutMs}ms）`));
    }, ackTimeoutMs);
    timer.unref?.();

    stream.on("data", onData);
    stream.on("close", onClosed);
    stream.on("end", onClosed);
    stream.on("error", onError);

    try {
      stream.write(line);
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * 构建向 AGY twr-wakeup Sidecar 投递事件的唤醒通知器：
 * - 支持真实 Unix Socket 与测试内存流注入；
 * - 等对端显式 { ack: true }，失败按退避策略最多重试 3 次并记排障日志；
 * - 即使对端未开启或路径不合法也安全降级，绝不抛异常阻断调度主链路。
 */
export function createWakeNotifier({
  socketPath = defaultWakeSocketPath(),
  connectStream,
  maxRetries = 3,
  retryDelaysMs = DEFAULT_RETRY_DELAYS,
  ackTimeoutMs = 3000,
  logger,
  disabled = false,
} = {}) {
  if (disabled) {
    return {
      enabled: false,
      socketPath: null,
      async notify() {
        return { ok: false, skipped: true };
      },
    };
  }

  const usingCustomStream = typeof connectStream === "function";
  const targetPath = typeof socketPath === "string" ? socketPath.trim() : "";
  if (!usingCustomStream && (!targetPath || Buffer.byteLength(targetPath, "utf8") > MACOS_SUN_PATH_SAFE_MAX)) {
    logger?.info?.("wake-notifier-disabled", {
      component: "notifier",
      detail: `无效或超长唤醒 Socket 路径：${targetPath}`,
    });
    return {
      enabled: false,
      socketPath: targetPath || null,
      async notify() {
        return { ok: false, skipped: true };
      },
    };
  }

  async function notify(event) {
    const payload = JSON.stringify(sanitizeEventForWake(event)) + "\n";
    let lastError = null;
    const totalAttempts = Math.max(1, maxRetries);

    for (let attempt = 1; attempt <= totalAttempts; attempt++) {
      let stream = null;
      try {
        stream = usingCustomStream
          ? await connectStream(attempt)
          : await connectWakeSocket(targetPath, ackTimeoutMs);
        await sendAndWaitAck(stream, payload, ackTimeoutMs);
        logger?.debug?.("wake-notify-ack", {
          component: "notifier",
          task: event?.task,
          waveId: event?.waveId,
          detail: { event: event?.event, attempt },
        });
        return { ok: true, attempts: attempt };
      } catch (err) {
        lastError = String(err?.message ?? err);
        try { stream?.destroy?.(); } catch {}
        if (attempt < totalAttempts) {
          const delay = retryDelaysMs[attempt - 1] ?? retryDelaysMs[retryDelaysMs.length - 1] ?? 150;
          if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        }
      }
    }

    logger?.info?.("wake-notify-failed", {
      component: "notifier",
      task: event?.task,
      waveId: event?.waveId,
      detail: { event: event?.event, attempts: totalAttempts, error: lastError },
    });
    return { ok: false, attempts: totalAttempts, error: lastError };
  }

  return {
    enabled: true,
    socketPath: usingCustomStream ? "memory-stream" : targetPath,
    notify,
  };
}
