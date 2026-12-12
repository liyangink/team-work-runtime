import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const LEVEL_RANK = { off: 0, info: 1, debug: 2 };
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROTATIONS = 3;

function sanitizeValue(value, keyHint = "") {
  if (value === null || value === undefined) return value;
  if (/token|secret|apikey|api_key|password|authorization|prompt|delivery/i.test(keyHint)) {
    return "[REDACTED]";
  }
  if (typeof value === "string") {
    const cleaned = value
      .replace(/\b(?:Bearer|token|api[_-]?key|secret)\b[=:\s]+\S+/gi, "[REDACTED]")
      .replace(/[\r\n]+/g, " ");
    return cleaned.length > 120 ? cleaned.slice(0, 117) + "..." : cleaned;
  }
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => sanitizeValue(item, keyHint));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeValue(v, k);
    }
    return out;
  }
  return value;
}

/**
 * 创建全局轮转 JSONL 排障日志器（仅写用户全局 ~/.team-work/logs/，绝不写入目标业务仓库）。
 */
export function createMcpLogger({
  logDir = process.env.TWR_LOG_DIR || path.join(os.homedir(), ".team-work", "logs"),
  filename = "tw-mcp.jsonl",
  level = process.env.TWR_LOG_LEVEL || "info",
} = {}) {
  const rank = LEVEL_RANK[String(level).toLowerCase()] ?? LEVEL_RANK.info;
  const logPath = path.join(logDir, filename);
  let writeQueue = Promise.resolve();

  async function rotateIfNeeded() {
    try {
      const st = await fsp.stat(logPath);
      if (st.size < MAX_FILE_BYTES) return;
      for (let i = MAX_ROTATIONS; i >= 1; i--) {
        const src = i === 1 ? logPath : `${logPath}.${i - 1}`;
        const dst = `${logPath}.${i}`;
        if (fs.existsSync(src)) {
          await fsp.rename(src, dst).catch(() => {});
        }
      }
    } catch {}
  }

  function write(entryLevel, event, fields = {}) {
    if ((LEVEL_RANK[entryLevel] ?? 1) > rank || rank === 0) return;
    const record = {
      ts: new Date().toISOString(),
      level: entryLevel,
      component: fields.component ?? "tw-mcp",
      ...(fields.task ? { task: fields.task } : {}),
      ...(fields.waveId ? { waveId: fields.waveId } : {}),
      ...(fields.key ? { key: fields.key } : {}),
      ...(fields.sessionId ? { sessionId: fields.sessionId } : {}),
      event,
      ...(fields.detail !== undefined ? { detail: sanitizeValue(fields.detail, "detail") } : {}),
    };
    const line = JSON.stringify(record) + "\n";
    writeQueue = writeQueue.then(async () => {
      await fsp.mkdir(logDir, { recursive: true });
      await rotateIfNeeded();
      await fsp.appendFile(logPath, line, { encoding: "utf8", mode: 0o600 });
    }).catch(() => {});
  }

  return {
    logPath,
    info: (event, fields) => write("info", event, fields),
    debug: (event, fields) => write("debug", event, fields),
    flush: () => writeQueue,
  };
}
