import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MAX_CONV_ENTRIES = 64;
const LOCK_STALE_MS = 5000;
const LOCK_WAIT_MS = 2500;
const mapWriteLocks = new Map();

/**
 * 返回 AGY 会话映射表默认全局路径（绝不写入目标业务仓库）。
 */
export function defaultConvMapPath(env = process.env) {
  const custom = env?.TWR_CONV_MAP_PATH?.trim();
  return custom || path.join(os.homedir(), ".team-work", "agy-conv-map.json");
}

/**
 * 构造同仓库不同任务互不串台的复合键：`${path.resolve(projectRoot)}\0${task}`。
 */
export function convMapKey(projectRoot, task) {
  return `${path.resolve(String(projectRoot))}\0${String(task).trim()}`;
}

/**
 * 基于 lock 文件的跨进程独占锁，与 agy/hooks/record-conv.mjs 共享同一锁定协议。
 */
async function withCrossProcessMapLock(mapPath, fn) {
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
        throw new Error(`获取跨进程映射锁超时：${lockPath}`);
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

/**
 * 原子更新 `~/.team-work/agy-conv-map.json`，结合进程内队列与跨进程独占锁，仅保留最近 64 条。
 */
export function writeConversationId({
  projectRoot,
  task,
  conversationId,
  mapPath = defaultConvMapPath(),
  now = Date.now(),
} = {}) {
  if (typeof projectRoot !== "string" || !projectRoot.trim() || typeof task !== "string" || !task.trim()) {
    return Promise.resolve(false);
  }
  if (typeof conversationId !== "string" || !conversationId.trim()) {
    return Promise.resolve(false);
  }

  const key = convMapKey(projectRoot, task);
  const convId = conversationId.trim();
  const prev = mapWriteLocks.get(mapPath) ?? Promise.resolve();
  const job = prev
    .catch(() => {})
    .then(() =>
      withCrossProcessMapLock(mapPath, async () => {
        let entries = {};
        try {
          const raw = await fsp.readFile(mapPath, "utf8");
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.entries === "object" && parsed.entries !== null && !Array.isArray(parsed.entries)) {
            entries = { ...parsed.entries };
          }
        } catch {}

        entries[key] = { conversationId: convId, updatedAt: now };

        const sorted = Object.entries(entries)
          .filter(([, v]) => v && typeof v.conversationId === "string" && typeof v.updatedAt === "number")
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .slice(0, MAX_CONV_ENTRIES);

        const nextPayload = {
          version: 1,
          entries: Object.fromEntries(sorted),
        };
        const tmpPath = `${mapPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`;
        try {
          await fsp.writeFile(tmpPath, JSON.stringify(nextPayload, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
          await fsp.rename(tmpPath, mapPath);
        } catch (err) {
          await fsp.unlink(tmpPath).catch(() => {});
          throw err;
        }
        return true;
      }),
    );

  mapWriteLocks.set(mapPath, job);
  return job.finally(() => {
    if (mapWriteLocks.get(mapPath) === job) {
      mapWriteLocks.delete(mapPath);
    }
  });
}

/**
 * 解析当前派单归属的 AGY conversationId：
 * 优先精确读取 Hook 写入的跨进程映射文件，未命中再回退进程启动继承的环境变量。
 */
export async function readConversationId({
  projectRoot,
  task,
  mapPath = defaultConvMapPath(),
  env = process.env,
} = {}) {
  if (typeof projectRoot === "string" && projectRoot.trim() && typeof task === "string" && task.trim()) {
    try {
      const raw = await fsp.readFile(mapPath, "utf8");
      const parsed = JSON.parse(raw);
      const entry = parsed?.entries?.[convMapKey(projectRoot, task)];
      if (typeof entry?.conversationId === "string" && entry.conversationId.trim()) {
        return entry.conversationId.trim();
      }
    } catch {}
  }
  const fallback = env?.ANTIGRAVITY_CONVERSATION_ID?.trim();
  return fallback || undefined;
}
