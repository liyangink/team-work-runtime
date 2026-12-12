#!/usr/bin/env node
// 自包含 PreToolUse Hook：
// 1. 维护 Lead (projectRoot, task) -> conversationId (agy-conv-map.json) 与方向 A 调用关联 (direct-call-bind.json)；
// 2. 基于 member-convs.json 对执行成员实行 Fail-Closed 正向白名单防递归拦截。
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_ENTRIES = 64;
const CALL_BIND_TTL_MS = 60_000;
const CALL_BIND_MAX_ENTRIES = 128;
const STDIN_TIMEOUT_MS = 3500;
const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 2500;

process.stdout.on("error", () => {});

function resolveConvMapPath() {
  const custom = process.env.TWR_CONV_MAP_PATH?.trim();
  return custom || path.join(os.homedir(), ".team-work", "agy-conv-map.json");
}

function resolveDirectCallBindPath() {
  const custom = process.env.TWR_DIRECT_CALL_BIND_PATH?.trim();
  return custom || path.join(os.homedir(), ".team-work", "mcp", "direct-call-bind.json");
}

function resolveMemberConvsPath() {
  const custom = process.env.TWR_MEMBER_CONVS_PATH?.trim();
  return custom || path.join(os.homedir(), ".team-work", "mcp", "member-convs.json");
}

function readAllStdin(timeoutMs = STDIN_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const chunks = [];
    let settled = false;
    const finish = (text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("close", onEnd);
      process.stdin.off("error", onError);
      resolve(text);
    };
    const onData = (chunk) => chunks.push(chunk);
    const onEnd = () => finish(Buffer.concat(chunks).toString("utf8"));
    const onError = () => finish("");
    const timer = setTimeout(() => finish(""), timeoutMs);
    timer.unref?.();

    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("close", onEnd);
    process.stdin.on("error", onError);
  });
}

async function withCrossProcessLock(mapPath, fn) {
  const lockPath = `${mapPath}.lock`;
  const token = `${process.pid}.${crypto.randomBytes(6).toString("hex")}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let acquired = false;

  await fsp.mkdir(path.dirname(mapPath), { recursive: true, mode: 0o700 });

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
        const lockErr = new Error(`获取文件锁超时：${mapPath}`);
        lockErr.code = "LOCK_TIMEOUT";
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
}

function parseMaybeJson(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {}
  }
  return null;
}

function parseMaybeQuotedString(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed.trim();
    } catch {}
  }
  return trimmed;
}

// —— 与 mcp/panel-projection.mjs 完全同构的工具名归一化与 callKey 计算 ——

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
  "tw-app-refresh-agy-models",
  "tw",
];

const GUARDED_TOOLS = new Set(CANONICAL_TOOLS);
const DIRECT_BIND_TOOLS = new Set(["agent-spawn", "agent-followup", "agent-status"]);
const ALLOW_TW_SUBCOMMANDS = new Set(["status", "run", "gate", "help", "models", "rules", "deliver", "review", "roles"]);

function normalizeToolName(rawName) {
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

function normalizeDirectArgs(canonical, rawArgs = {}) {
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

function computeDirectCallKey(canonicalTool, rawArgs = {}) {
  const normalized = normalizeDirectArgs(canonicalTool, rawArgs);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify({ tool: canonicalTool, args: normalized }))
    .digest("hex")
    .slice(0, 32);
}

function extractToolInvocation(payload) {
  const outerName = parseMaybeQuotedString(payload?.toolCall?.name);
  const outerArgs = parseMaybeJson(payload?.toolCall?.args) ?? {};

  if (outerName && !/^(?:call_mcp_tool|mcp_tool)$/i.test(outerName)) {
    return { canonicalTool: normalizeToolName(outerName), args: outerArgs };
  }

  if (!outerName || /^(?:call_mcp_tool|mcp_tool)$/i.test(outerName)) {
    const innerName = parseMaybeQuotedString(
      outerArgs.ToolName ?? outerArgs.toolName ?? outerArgs.tool_name ?? outerArgs.name,
    );
    if (!innerName) return null;
    const innerArgs =
      parseMaybeJson(outerArgs.Arguments ?? outerArgs.arguments ?? outerArgs.args) ?? outerArgs;
    return { canonicalTool: normalizeToolName(innerName), args: innerArgs };
  }

  return null;
}

function extractTwSubcommand(argsArray) {
  if (!Array.isArray(argsArray) || argsArray.some((x) => typeof x !== "string")) return null;
  const valueFlags = new Set(["-c", "-C", "--project-root", "--cwd", "--profile", "--task"]);
  for (let i = 0; i < argsArray.length; i++) {
    const tok = argsArray[i].trim();
    if (!tok) continue;
    if (tok.startsWith("-")) {
      if (!tok.includes("=") && valueFlags.has(tok)) {
        i += 1;
      }
      continue;
    }
    return tok.toLowerCase();
  }
  return null;
}

async function checkMemberDecision(conversationId, canonicalTool, args) {
  const memberPath = resolveMemberConvsPath();
  let raw;
  try {
    raw = await fsp.readFile(memberPath, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") return { decision: "allow" };
    return {
      decision: "deny",
      reason: `读取成员防递归守卫表失败（${err?.code || "READ_ERROR"}），受控工具已安全拦截。`,
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.members !== "object" || Array.isArray(parsed.members)) {
      throw new Error("invalid schema");
    }
  } catch {
    return {
      decision: "deny",
      reason: "成员防递归守卫表已损坏或格式无效，受控工具已 Fail-Closed 安全拦截。",
    };
  }

  if (!Object.hasOwn(parsed.members, conversationId)) {
    return { decision: "allow" };
  }

  if (canonicalTool === "tw") {
    const subcmd = extractTwSubcommand(args?.args);
    if (!subcmd || !ALLOW_TW_SUBCOMMANDS.has(subcmd)) {
      return {
        decision: "deny",
        reason: `当前会话为执行成员，禁止执行 tw 写/控制子命令（${subcmd || "unknown"}）；仅允许只读查询与 deliver/review 交付。`,
      };
    }
    if (subcmd === "roles") {
      const hasMutatingFlag = (args?.args || []).some((a) => /^--(?:set|clear|resolve)(?:=|$)/i.test(String(a).trim()));
      if (hasMutatingFlag) {
        return {
          decision: "deny",
          reason: "当前会话为执行成员，禁止修改 tw roles 配置（仅允许只读查看）。",
        };
      }
    }
    return { decision: "allow" };
  }

  return {
    decision: "deny",
    reason: `当前会话为执行成员，禁止嵌套派发、干预或修改全局配置（已拦截 ${canonicalTool}）；请完成工作后直接回复或交付。`,
  };
}

async function recordTwDispatchMap(conversationId, args) {
  const projectRoot = parseMaybeQuotedString(args?.projectRoot);
  const task = parseMaybeQuotedString(args?.task);
  if (!projectRoot || !task) return;

  const mapPath = resolveConvMapPath();
  await withCrossProcessLock(mapPath, async () => {
    let entries = {};
    try {
      const existing = JSON.parse(await fsp.readFile(mapPath, "utf8"));
      if (existing && typeof existing.entries === "object" && existing.entries !== null && !Array.isArray(existing.entries)) {
        entries = { ...existing.entries };
      }
    } catch {}

    const key = `${path.resolve(projectRoot)}\0${task}`;
    entries[key] = { conversationId, updatedAt: Date.now() };

    const kept = Object.entries(entries)
      .filter(([, v]) => v && typeof v.conversationId === "string" && typeof v.updatedAt === "number")
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_ENTRIES);

    const tmpPath = `${mapPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
      await fsp.writeFile(
        tmpPath,
        JSON.stringify({ version: 1, entries: Object.fromEntries(kept) }, null, 2) + "\n",
        { encoding: "utf8", mode: 0o600 },
      );
      await fsp.rename(tmpPath, mapPath);
    } catch {
      await fsp.unlink(tmpPath).catch(() => {});
    }
  });
}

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

async function recordDirectCallBind(conversationId, canonicalTool, args) {
  const bindPath = resolveDirectCallBindPath();
  const callKey = computeDirectCallKey(canonicalTool, args);
  const now = Date.now();
  await withCrossProcessLock(bindPath, async () => {
    let queues = {};
    try {
      const existing = JSON.parse(await fsp.readFile(bindPath, "utf8"));
      if (existing && typeof existing.queues === "object" && existing.queues !== null && !Array.isArray(existing.queues)) {
        queues = pruneCallBindMap(existing.queues, now);
      }
    } catch {}

    const cur = Array.isArray(queues[callKey]) ? queues[callKey] : [];
    cur.push({ conversationId, ts: now });
    queues[callKey] = cur;

    const tmpPath = `${bindPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    await fsp.writeFile(
      tmpPath,
      JSON.stringify({ schemaVersion: 1, queues }, null, 2) + "\n",
      { encoding: "utf8", mode: 0o600 },
    );
    await fsp.rename(tmpPath, bindPath);
  });
}

async function main() {
  let output = { decision: "allow" };
  try {
    const raw = await readAllStdin();
    if (!raw.trim()) return;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }

    const conversationId = parseMaybeQuotedString(payload?.conversationId);
    const inv = extractToolInvocation(payload);
    if (!conversationId || !inv || !GUARDED_TOOLS.has(inv.canonicalTool)) {
      return;
    }

    const memberCheck = await checkMemberDecision(conversationId, inv.canonicalTool, inv.args);
    if (memberCheck.decision !== "allow") {
      output = memberCheck;
      return;
    }

    if (inv.canonicalTool === "tw-dispatch") {
      await recordTwDispatchMap(conversationId, inv.args).catch(() => {});
    } else if (DIRECT_BIND_TOOLS.has(inv.canonicalTool)) {
      try {
        await recordDirectCallBind(conversationId, inv.canonicalTool, inv.args);
      } catch (err) {
        output = {
          decision: "deny",
          reason: `写入方向 A 主对话调用关联失败（${String(err?.message ?? err)}），为防跨对话串台已安全拦截。`,
        };
      }
    }
  } catch {
    output = { decision: "allow" };
  } finally {
    process.stdout.write(JSON.stringify(output) + "\n");
    process.exitCode = 0;
  }
}

await main();
