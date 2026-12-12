#!/usr/bin/env node
// 自包含 PreToolUse Hook：带跨进程文件锁从 stdin 提取 conversationId 与 (projectRoot, task) 写入 ~/.team-work/agy-conv-map.json。
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_ENTRIES = 64;
const STDIN_TIMEOUT_MS = 3500;
const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 2500;

process.stdout.on("error", () => {});

function resolveConvMapPath() {
  const custom = process.env.TWR_CONV_MAP_PATH?.trim();
  return custom || path.join(os.homedir(), ".team-work", "agy-conv-map.json");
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
      if (Date.now() >= deadline) return;
      await new Promise((r) => setTimeout(r, 12));
    } finally {
      try { await fh?.close(); } catch {}
    }
  }

  try {
    await fn();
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

function extractDispatchTarget(payload) {
  const outerName = parseMaybeQuotedString(payload?.toolCall?.name);
  const outerArgs = parseMaybeJson(payload?.toolCall?.args);
  if (!outerArgs) return null;

  // 直调形态（例如 mcp_team-work-runtime_tw-dispatch）
  if (/tw[-_]dispatch/i.test(outerName)) {
    const projectRoot = parseMaybeQuotedString(outerArgs.projectRoot);
    const task = parseMaybeQuotedString(outerArgs.task);
    return projectRoot && task ? { projectRoot, task } : null;
  }

  // 包装形态（例如 call_mcp_tool / mcp_tool 转发懒加载 MCP 工具）
  if (!outerName || /^(?:call_mcp_tool|mcp_tool)$/i.test(outerName)) {
    const innerName = parseMaybeQuotedString(
      outerArgs.ToolName ?? outerArgs.toolName ?? outerArgs.tool_name ?? outerArgs.name,
    );
    if (!innerName || !/tw[-_]dispatch/i.test(innerName)) return null;
    const innerArgs =
      parseMaybeJson(outerArgs.Arguments ?? outerArgs.arguments ?? outerArgs.args) ?? outerArgs;
    const projectRoot = parseMaybeQuotedString(innerArgs.projectRoot);
    const task = parseMaybeQuotedString(innerArgs.task);
    return projectRoot && task ? { projectRoot, task } : null;
  }

  return null;
}

async function main() {
  try {
    const raw = await readAllStdin();
    if (!raw.trim()) return;
    const payload = JSON.parse(raw);

    const conversationId = parseMaybeQuotedString(payload?.conversationId);
    const target = extractDispatchTarget(payload);
    if (!conversationId || !target) return;
    const { projectRoot, task } = target;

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
  } catch {
    // 严格 fail-open：即使载荷或锁异常也不阻断工具调用
  } finally {
    process.stdout.write('{"decision":"allow"}\n');
    process.exitCode = 0;
  }
}

await main();
