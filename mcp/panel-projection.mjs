import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 3000;
const CALL_BIND_TTL_MS = 60_000;
const CALL_BIND_MAX_ENTRIES = 128;
const SESSION_OWNERS_MAX = 2048;
const MEMBER_CONVS_MAX = 256;
const PANEL_SESSIONS_MAX = 64;
const DIRECT_RESULTS_MAX = 64;
const MAX_RESULT_BYTES = 64 * 1024;
const STREAMS_MAX_FILES = 64;
const STREAM_MAX_FILE_BYTES = 2 * 1024 * 1024;
const STREAM_MAX_FIELD_BYTES = 8192;
const streamCappedFiles = new Set();

const processQueues = new Map();

function runInProcessQueue(key, fn) {
  const prev = processQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  const tracked = next.finally(() => {
    if (processQueues.get(key) === tracked) {
      processQueues.delete(key);
    }
  });
  processQueues.set(key, tracked);
  return next;
}

export function resolveMcpStateDir(env = process.env) {
  return path.join(env?.HOME?.trim() || os.homedir(), ".team-work", "mcp");
}

export function resolveDirectCallBindPath(env = process.env) {
  return env?.TWR_DIRECT_CALL_BIND_PATH?.trim() || path.join(resolveMcpStateDir(env), "direct-call-bind.json");
}

export function resolveSessionOwnersPath(env = process.env) {
  return env?.TWR_SESSION_OWNERS_PATH?.trim() || path.join(resolveMcpStateDir(env), "session-owners.json");
}

export function resolveMemberConvsPath(env = process.env) {
  return env?.TWR_MEMBER_CONVS_PATH?.trim() || path.join(resolveMcpStateDir(env), "member-convs.json");
}

export function resolvePanelSessionsPath(env = process.env) {
  return env?.TWR_PANEL_SESSIONS_PATH?.trim() || path.join(resolveMcpStateDir(env), "panel-sessions.json");
}

export function resolveDirectResultsDir(env = process.env) {
  return env?.TWR_DIRECT_RESULTS_DIR?.trim() || path.join(resolveMcpStateDir(env), "direct-results");
}

export function resolveDirectInflightPath(env = process.env) {
  return env?.TWR_DIRECT_INFLIGHT_PATH?.trim() || path.join(resolveMcpStateDir(env), "direct-inflight.json");
}

export function resolveStreamsDir(env = process.env) {
  return env?.TWR_STREAMS_DIR?.trim() || path.join(resolveMcpStateDir(env), "streams");
}

async function withCrossProcessLock(targetPath, fn) {
  return runInProcessQueue(targetPath, async () => {
    const lockPath = `${targetPath}.lock`;
    const token = `${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    await fsp.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 });

    let acquired = false;
    while (!acquired) {
      let fh = null;
      try {
        fh = await fsp.open(lockPath, "wx", 0o600);
        await fh.writeFile(JSON.stringify({ pid: process.pid, token, ts: Date.now() }));
        acquired = true;
      } catch (err) {
        if (err?.code !== "EEXIST") throw err;
        try {
          const st = await fsp.stat(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            await fsp.unlink(lockPath).catch(() => {});
            continue;
          }
        } catch {}
        if (Date.now() >= deadline) {
          const lockErr = new Error(`获取状态文件锁超时：${targetPath}`);
          lockErr.code = "STATE_LOCK_TIMEOUT";
          throw lockErr;
        }
        await new Promise((r) => setTimeout(r, 12));
      } finally {
        try { await fh?.close(); } catch {}
      }
    }

    try {
      return await fn();
    } finally {
      try {
        const cur = await fsp.readFile(lockPath, "utf8");
        if (cur.includes(token)) {
          await fsp.unlink(lockPath).catch(() => {});
        }
      } catch {}
    }
  });
}

async function readJsonSafe(filePath, fallback) {
  try {
    const raw = await fsp.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch (err) {
    if (err?.code === "ENOENT") return fallback;
    return fallback;
  }
}

async function atomicWriteJson(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await fsp.rename(tmpPath, filePath);
  await fsp.chmod(filePath, 0o600).catch(() => {});
}

// —— 与 agy/hooks/record-conv.mjs 完全同构的工具名归一化与 callKey 计算 ——

const CANONICAL_TOOLS = [
  "agent-models",
  "agent-spawn",
  "agent-followup",
  "agent-status",
  "tw-dispatch",
  "tw-progress",
  "tw-config-open",
  "tw-app-get-state",
  "tw-app-save-config",
  "tw",
];

export function normalizeToolName(rawName) {
  if (typeof rawName !== "string") return "";
  const lower = rawName.trim().toLowerCase().replace(/_/g, "-");
  if (!lower) return "";
  for (const canonical of CANONICAL_TOOLS) {
    if (lower === canonical) return canonical;
    if (lower.endsWith(`-${canonical}`) || lower.endsWith(`:${canonical}`) || lower.endsWith(`/${canonical}`)) {
      return canonical;
    }
  }
  return lower;
}

function sortJsonValue(val) {
  if (val === undefined) return undefined;
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map((item) => (item === undefined ? null : sortJsonValue(item)));
  const out = {};
  for (const k of Object.keys(val).sort()) {
    const sorted = sortJsonValue(val[k]);
    if (sorted !== undefined) out[k] = sorted;
  }
  return out;
}

function resolveOptionalPath(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed;
}

export function normalizeDirectArgs(toolName, rawArgs = {}) {
  const canonical = normalizeToolName(toolName);
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};

  if (canonical === "agent-models") {
    return { refresh: Boolean(args.refresh) };
  }
  if (canonical === "agent-spawn") {
    const tasks = Array.isArray(args.tasks)
      ? args.tasks.map((t) => {
          const item = t && typeof t === "object" ? t : {};
          const out = {
            model: typeof item.model === "string" ? item.model.trim() : "",
            prompt: typeof item.prompt === "string" ? item.prompt : "",
            title: typeof item.title === "string" ? item.title.trim() : "",
          };
          if (typeof item.platform === "string" && item.platform.trim()) {
            out.platform = item.platform.trim().toLowerCase();
          }
          if (typeof item.effort === "string" && item.effort.trim()) {
            out.effort = item.effort.trim();
          }
          return out;
        })
      : [];
    const projectRoot = resolveOptionalPath(args.projectRoot);
    return sortJsonValue({
      ...(projectRoot !== undefined ? { projectRoot } : {}),
      tasks,
    });
  }
  if (canonical === "agent-followup") {
    const projectRoot = resolveOptionalPath(args.projectRoot);
    return sortJsonValue({
      sessionId: typeof args.sessionId === "string" ? args.sessionId.trim() : "",
      prompt: typeof args.prompt === "string" ? args.prompt : "",
      ...(projectRoot !== undefined ? { projectRoot } : {}),
    });
  }
  if (canonical === "agent-status") {
    const projectRoot = resolveOptionalPath(args.projectRoot);
    return sortJsonValue({
      action: typeof args.action === "string" && args.action.trim() ? args.action.trim() : "status",
      ...(typeof args.sessionId === "string" && args.sessionId.trim() ? { sessionId: args.sessionId.trim() } : {}),
      ...(typeof args.batchId === "string" && args.batchId.trim() ? { batchId: args.batchId.trim() } : {}),
      ...(projectRoot !== undefined ? { projectRoot } : {}),
    });
  }
  return sortJsonValue(args);
}

export function computeDirectCallKey(toolName, rawArgs = {}) {
  const canonical = normalizeToolName(toolName);
  const normalized = normalizeDirectArgs(canonical, rawArgs);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ tool: canonical, args: normalized }))
    .digest("hex")
    .slice(0, 32);
}

// —— 1. direct-call-bind.json ——

function pruneCallBindMap(queues, now = Date.now()) {
  const kept = [];
  for (const [key, list] of Object.entries(queues || {})) {
    if (!Array.isArray(list)) continue;
    const valid = list.filter(
      (item) =>
        item &&
        typeof item.conversationId === "string" &&
        item.conversationId.trim() &&
        typeof item.ts === "number" &&
        now - item.ts <= CALL_BIND_TTL_MS,
    );
    if (valid.length > 0) {
      kept.push([key, valid, valid[valid.length - 1].ts]);
    }
  }
  kept.sort((a, b) => b[2] - a[2]);
  const out = {};
  let count = 0;
  for (const [key, valid] of kept) {
    if (count >= CALL_BIND_MAX_ENTRIES) break;
    const sliceCount = Math.min(valid.length, CALL_BIND_MAX_ENTRIES - count);
    out[key] = valid.slice(-sliceCount);
    count += sliceCount;
  }
  return out;
}

export async function enqueueDirectCallBind({ toolName, args, conversationId, env = process.env, now = Date.now() }) {
  const convId = typeof conversationId === "string" ? conversationId.trim() : "";
  if (!convId) return null;
  const bindPath = resolveDirectCallBindPath(env);
  const callKey = computeDirectCallKey(toolName, args);
  await withCrossProcessLock(bindPath, async () => {
    const data = await readJsonSafe(bindPath, { schemaVersion: 1, queues: {} });
    const queues = pruneCallBindMap(data.queues, now);
    const cur = Array.isArray(queues[callKey]) ? queues[callKey] : [];
    cur.push({ conversationId: convId, ts: now });
    queues[callKey] = cur;
    await atomicWriteJson(bindPath, { schemaVersion: 1, queues });
  });
  return callKey;
}

export async function consumeDirectCallBind({ toolName, args, env = process.env, now = Date.now() }) {
  const testConvId = env?.TWR_TEST_LEAD_CONV_ID?.trim();
  if (testConvId) return testConvId;
  const bindPath = resolveDirectCallBindPath(env);
  const callKey = computeDirectCallKey(toolName, args);
  return withCrossProcessLock(bindPath, async () => {
    const data = await readJsonSafe(bindPath, { schemaVersion: 1, queues: {} });
    const queues = pruneCallBindMap(data.queues, now);
    const list = queues[callKey];
    if (!Array.isArray(list) || list.length === 0) {
      await atomicWriteJson(bindPath, { schemaVersion: 1, queues });
      return null;
    }
    const popped = list.shift();
    if (list.length === 0) delete queues[callKey];
    await atomicWriteJson(bindPath, { schemaVersion: 1, queues });
    return popped?.conversationId ?? null;
  });
}

// —— 2. session-owners.json（不可覆盖防串台锁） ——

function makeOwnerError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

export async function bindSessionOwner({
  sessionId,
  leadConversationId = null,
  platform,
  mode = "direct",
  projectRoot = null,
  env = process.env,
} = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) throw makeOwnerError("INVALID_PARAMS", "bindSessionOwner 缺少 sessionId");
  const ownersPath = resolveSessionOwnersPath(env);
  return withCrossProcessLock(ownersPath, async () => {
    const data = await readJsonSafe(ownersPath, { schemaVersion: 1, owners: {} });
    const owners = data.owners && typeof data.owners === "object" ? { ...data.owners } : {};
    const existing = owners[sid];
    if (existing) {
      if (existing.leadConversationId !== (leadConversationId ?? null)) {
        throw makeOwnerError(
          "SESSION_OWNERSHIP_MISMATCH",
          `会话 ${sid} 已不可覆盖绑定至另一主对话，禁止重新归属`,
        );
      }
      return existing;
    }
    const entries = Object.entries(owners);
    if (entries.length >= SESSION_OWNERS_MAX) {
      entries.sort((a, b) => String(a[1]?.createdAt || "").localeCompare(String(b[1]?.createdAt || "")));
      for (let i = 0; i <= entries.length - SESSION_OWNERS_MAX; i++) {
        delete owners[entries[i][0]];
      }
    }
    const record = {
      leadConversationId: leadConversationId || null,
      platform,
      mode,
      projectRoot: projectRoot || null,
      createdAt: new Date().toISOString(),
    };
    owners[sid] = record;
    await atomicWriteJson(ownersPath, { schemaVersion: 1, owners });
    return record;
  });
}

export async function getSessionOwner(sessionId, { env = process.env } = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return null;
  const ownersPath = resolveSessionOwnersPath(env);
  const data = await readJsonSafe(ownersPath, { schemaVersion: 1, owners: {} });
  return data.owners?.[sid] ?? null;
}

export async function assertSessionOwner(sessionId, callerLeadConvId, { env = process.env } = {}) {
  const owner = await getSessionOwner(sessionId, { env });
  if (!owner) {
    throw makeOwnerError(
      "SESSION_OWNER_UNKNOWN",
      `未登记会话 ${sessionId} 的归属信息（拒绝接管外部或未知来源历史会话）`,
    );
  }
  if (owner.leadConversationId && owner.leadConversationId !== callerLeadConvId) {
    throw makeOwnerError(
      "SESSION_OWNERSHIP_MISMATCH",
      `会话 ${sessionId} 归属另一主对话，禁止跨对话读取、续聊或取消`,
    );
  }
  return owner;
}

// —— 3. member-convs.json（防递归守卫表，禁删 running） ——

function trimMemberConvs(members) {
  const list = Object.entries(members || {});
  if (list.length <= MEMBER_CONVS_MAX) return members;
  const settled = list
    .filter(([, rec]) => rec?.status !== "running")
    .sort((a, b) => String(a[1]?.updatedAt || a[1]?.createdAt || "").localeCompare(String(b[1]?.updatedAt || b[1]?.createdAt || "")));
  const out = { ...members };
  let excess = list.length - MEMBER_CONVS_MAX;
  for (const [sid] of settled) {
    if (excess <= 0) break;
    delete out[sid];
    excess -= 1;
  }
  return out;
}

export async function markMemberConvRunning({
  sessionId,
  leadConversationId = null,
  platform = "agy",
  mode = "direct",
  env = process.env,
} = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return null;
  const memberPath = resolveMemberConvsPath(env);
  return withCrossProcessLock(memberPath, async () => {
    const data = await readJsonSafe(memberPath, { schemaVersion: 1, members: {} });
    const members = data.members && typeof data.members === "object" ? { ...data.members } : {};
    const nowIso = new Date().toISOString();
    members[sid] = {
      leadConversationId: leadConversationId || null,
      platform,
      mode,
      status: "running",
      createdAt: members[sid]?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    const trimmed = trimMemberConvs(members);
    await atomicWriteJson(memberPath, { schemaVersion: 1, members: trimmed });
    return trimmed[sid];
  });
}

export async function markMemberConvSettled({ sessionId, status = "done", env = process.env } = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return null;
  const memberPath = resolveMemberConvsPath(env);
  return withCrossProcessLock(memberPath, async () => {
    const data = await readJsonSafe(memberPath, { schemaVersion: 1, members: {} });
    const members = data.members && typeof data.members === "object" ? { ...data.members } : {};
    if (!members[sid]) return null;
    members[sid] = {
      ...members[sid],
      status,
      updatedAt: new Date().toISOString(),
    };
    const trimmed = trimMemberConvs(members);
    await atomicWriteJson(memberPath, { schemaVersion: 1, members: trimmed });
    return trimmed[sid];
  });
}

// —— 4. panel-sessions.json（仅作 64 条展示投影） ——

export async function upsertPanelSession(record, { env = process.env } = {}) {
  const sid = typeof record?.sessionId === "string" ? record.sessionId.trim() : "";
  if (!sid) return null;
  const panelPath = resolvePanelSessionsPath(env);
  return withCrossProcessLock(panelPath, async () => {
    const data = await readJsonSafe(panelPath, { schemaVersion: 1, sessions: {} });
    const sessions = data.sessions && typeof data.sessions === "object" ? { ...data.sessions } : {};
    const prev = sessions[sid];
    sessions[sid] = {
      ...(prev || {}),
      ...record,
      sessionId: sid,
      leadConversationId: prev?.leadConversationId ?? record.leadConversationId ?? null,
    };
    const entries = Object.entries(sessions);
    if (entries.length > PANEL_SESSIONS_MAX) {
      const evictable = entries
        .filter(([, item]) => item?.status !== "running")
        .sort((a, b) => String(a[1]?.settledAt || a[1]?.startedAt || "").localeCompare(String(b[1]?.settledAt || b[1]?.startedAt || "")));
      let excess = entries.length - PANEL_SESSIONS_MAX;
      for (const [oldSid] of evictable) {
        if (excess <= 0) break;
        delete sessions[oldSid];
        excess -= 1;
      }
    }
    await atomicWriteJson(panelPath, { schemaVersion: 1, sessions });
    return sessions[sid];
  });
}

export async function readPanelSessions({ leadConversationId, env = process.env } = {}) {
  const panelPath = resolvePanelSessionsPath(env);
  const data = await readJsonSafe(panelPath, { schemaVersion: 1, sessions: {} });
  const list = Object.values(data.sessions || {});
  if (leadConversationId === undefined) return list;
  return list.filter((item) => item?.leadConversationId === leadConversationId);
}

// —— 5. direct-results/<sessionId>.json（末轮 64 KiB 缓存，LRU 64 份） ——

function sanitizeSessionFileId(sessionId) {
  return String(sessionId || "").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function clampUtf8Tail(text, maxBytes = MAX_RESULT_BYTES) {
  if (typeof text !== "string" || !text) return { text: "", truncated: false };
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start += 1;
  return { text: buf.subarray(start).toString("utf8"), truncated: true };
}

export async function writeDirectResult({ sessionId, platform, text, truncated = false, env = process.env } = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid || typeof text !== "string" || !text) return null;
  const dir = resolveDirectResultsDir(env);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const safeName = `${sanitizeSessionFileId(sid)}.json`;
  const targetPath = path.join(dir, safeName);
  const clamped = clampUtf8Tail(text, MAX_RESULT_BYTES);
  const payload = {
    sessionId: sid,
    platform: platform || "dsh",
    text: clamped.text,
    truncated: Boolean(truncated || clamped.truncated),
    savedAt: new Date().toISOString(),
  };
  await atomicWriteJson(targetPath, payload);

  // 清理超出 64 条的旧缓存文件
  try {
    const names = (await fsp.readdir(dir)).filter((n) => n.endsWith(".json"));
    if (names.length > DIRECT_RESULTS_MAX) {
      const stats = await Promise.all(
        names.map(async (n) => {
          const fp = path.join(dir, n);
          const st = await fsp.stat(fp).catch(() => null);
          return st ? { fp, mtimeMs: st.mtimeMs } : null;
        }),
      );
      const valid = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (let i = 0; i < valid.length - DIRECT_RESULTS_MAX; i++) {
        await fsp.unlink(valid[i].fp).catch(() => {});
      }
    }
  } catch {}
  return payload;
}

export async function readDirectResult(sessionId, { env = process.env } = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return null;
  const dir = resolveDirectResultsDir(env);
  const targetPath = path.join(dir, `${sanitizeSessionFileId(sid)}.json`);
  return readJsonSafe(targetPath, null);
}

// —— 5b. streams/<sessionId>.jsonl（DSH 实时脱敏观测流，LRU 64 份，单文件上限 2 MiB） ——

function redactAndClampStreamText(text, maxBytes = STREAM_MAX_FIELD_BYTES) {
  if (typeof text !== "string" || !text) return "";
  const redacted = text.replace(/\b(?:Bearer|token|api[_-]?key|secret|password|csrf)\b[=:\s]+\S+/gi, "[REDACTED]");
  const buf = Buffer.from(redacted, "utf8");
  if (buf.length <= maxBytes) return redacted;
  let end = Math.max(0, maxBytes - 15);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8") + "\n...[已截断]";
}

function sanitizeStreamEvent(event) {
  if (!event || typeof event !== "object") return null;
  const out = { kind: String(event.kind || "note"), ts: typeof event.ts === "number" ? event.ts : Date.now() };
  for (const key of ["callId", "name", "status", "message"]) {
    if (typeof event[key] === "string" && event[key]) out[key] = event[key].slice(0, 240);
  }
  for (const key of ["text", "input", "output", "error"]) {
    if (typeof event[key] === "string" && event[key].length > 0) {
      out[key] = redactAndClampStreamText(event[key], STREAM_MAX_FIELD_BYTES);
    }
  }
  if (typeof event.used === "number") out.used = event.used;
  if (typeof event.size === "number") out.size = event.size;
  return out;
}

export async function appendMemberStreamEvent({ sessionId, event, env = process.env } = {}) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  const sanitized = sanitizeStreamEvent(event);
  if (!sid || !sanitized) return false;
  const dir = resolveStreamsDir(env);
  const targetPath = path.join(dir, `${sanitizeSessionFileId(sid)}.jsonl`);
  if (streamCappedFiles.has(targetPath)) return false;

  return runInProcessQueue(`stream:${targetPath}`, async () => {
    if (streamCappedFiles.has(targetPath)) return false;
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const existingStat = await fsp.stat(targetPath).catch(() => null);
    if (existingStat && existingStat.size >= STREAM_MAX_FILE_BYTES) {
      streamCappedFiles.add(targetPath);
      const notice = JSON.stringify({
        kind: "status",
        status: "truncated",
        message: "观测流达到 2 MiB 上限，已停止追加",
        ts: Date.now(),
      }) + "\n";
      await fsp.appendFile(targetPath, notice, { encoding: "utf8", mode: 0o600 }).catch(() => {});
      return false;
    }

    await fsp.appendFile(targetPath, JSON.stringify(sanitized) + "\n", { encoding: "utf8", mode: 0o600 });
    if (!existingStat) {
      // 首次新建流文件时执行 LRU 64 份上限清理
      try {
        const names = (await fsp.readdir(dir)).filter((n) => n.endsWith(".jsonl"));
        if (names.length > STREAMS_MAX_FILES) {
          const stats = await Promise.all(
            names.map(async (n) => {
              const fp = path.join(dir, n);
              const st = await fsp.stat(fp).catch(() => null);
              return st ? { fp, mtimeMs: st.mtimeMs } : null;
            }),
          );
          const valid = stats.filter(Boolean).sort((a, b) => a.mtimeMs - b.mtimeMs);
          for (let i = 0; i < valid.length - STREAMS_MAX_FILES; i++) {
            await fsp.unlink(valid[i].fp).catch(() => {});
            streamCappedFiles.delete(valid[i].fp);
          }
        }
      } catch {}
    }
    return true;
  });
}

// —— 6. direct-inflight.json ——

export async function readDirectInflight({ env = process.env } = {}) {
  const inflightPath = resolveDirectInflightPath(env);
  return withCrossProcessLock(inflightPath, async () => {
    const data = await readJsonSafe(inflightPath, { schemaVersion: 1, batches: {} });
    return data.batches && typeof data.batches === "object" ? data.batches : {};
  });
}

export async function upsertDirectBatch(batchRecord, { env = process.env } = {}) {
  const batchId = typeof batchRecord?.batchId === "string" ? batchRecord.batchId.trim() : "";
  if (!batchId) return null;
  const inflightPath = resolveDirectInflightPath(env);
  return withCrossProcessLock(inflightPath, async () => {
    const data = await readJsonSafe(inflightPath, { schemaVersion: 1, batches: {} });
    const batches = data.batches && typeof data.batches === "object" ? { ...data.batches } : {};
    batches[batchId] = batchRecord;
    await atomicWriteJson(inflightPath, { schemaVersion: 1, batches });
    return batchRecord;
  });
}

export async function removeDirectBatch(batchId, { env = process.env } = {}) {
  const bid = typeof batchId === "string" ? batchId.trim() : "";
  if (!bid) return;
  const inflightPath = resolveDirectInflightPath(env);
  await withCrossProcessLock(inflightPath, async () => {
    const data = await readJsonSafe(inflightPath, { schemaVersion: 1, batches: {} });
    const batches = data.batches && typeof data.batches === "object" ? { ...data.batches } : {};
    if (!Object.hasOwn(batches, bid)) return;
    delete batches[bid];
    await atomicWriteJson(inflightPath, { schemaVersion: 1, batches });
  });
}
