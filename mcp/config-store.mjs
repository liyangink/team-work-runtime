import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const MACOS_SUN_PATH_SAFE_MAX = 99;
const MIN_STALL_MS = 10_000;
const MAX_STALL_MS = 3_600_000;
const DEFAULT_STALL_MS = 600_000;
const VALID_LOG_LEVELS = new Set(["off", "info", "debug"]);
const VALID_TIERS = ["junior", "senior", "expert"];

export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: 1,
  runtime: Object.freeze({
    dshSocketPath: "",
    logDir: "",
    logLevel: "info",
    stallThresholdMs: DEFAULT_STALL_MS,
  }),
  agyTiers: Object.freeze({
    junior: Object.freeze([]),
    senior: Object.freeze([]),
    expert: Object.freeze([]),
  }),
});

function makeConfigError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cloneDefaultConfig() {
  return {
    schemaVersion: 1,
    runtime: { ...DEFAULT_CONFIG.runtime },
    agyTiers: { junior: [], senior: [], expert: [] },
  };
}

function deriveModelFamily(modelId) {
  const lower = String(modelId || "").trim().toLowerCase();
  if (!lower) return "unknown";
  if (lower.startsWith("claude")) return "claude";
  if (lower.startsWith("gemini")) return "gemini";
  if (lower.startsWith("gpt")) return "gpt";
  return lower.split(/[-_]/)[0] || "unknown";
}

function resolveRealPathWithTail(targetPath) {
  const normalized = path.resolve(targetPath);
  const tail = [];
  let cursor = normalized;
  while (true) {
    try {
      const real = fs.realpathSync(cursor);
      return path.join(real, ...tail);
    } catch (err) {
      if (err?.code === "ENOENT") {
        const parent = path.dirname(cursor);
        if (parent === cursor) break;
        tail.unshift(path.basename(cursor));
        cursor = parent;
        continue;
      }
      throw err;
    }
  }
  return normalized;
}

export function resolveConfigPath(env = process.env) {
  const explicit = env?.TWR_CONFIG_PATH?.trim();
  if (explicit) return explicit;
  const pluginData = env?.PLUGIN_DATA?.trim();
  if (pluginData) return path.join(pluginData, "config.json");
  const home = env?.HOME?.trim() || os.homedir();
  return path.join(home, ".team-work", "mcp", "config.json");
}

export function resolveRuntimeSettingsPath(env = process.env) {
  const explicit = env?.TWR_RUNTIME_SETTINGS_PATH?.trim();
  if (explicit) return explicit;
  const home = env?.HOME?.trim() || os.homedir();
  return path.join(home, ".team-work", "mcp", "runtime-settings.json");
}

export function resolveAllowedLogRoots(env = process.env) {
  const home = env?.HOME?.trim() || os.homedir();
  const rawRoots = [
    path.join(home, ".team-work"),
    env?.PLUGIN_DATA?.trim() || "",
    os.tmpdir(),
    ...(env?.TWR_ALLOWED_LOG_ROOTS ? String(env.TWR_ALLOWED_LOG_ROOTS).split(path.delimiter) : []),
  ].filter(Boolean);

  return [...new Set(rawRoots.map((root) => resolveRealPathWithTail(root)))];
}

/**
 * 校验自定义 logDir：留空允许；非空必须为绝对路径、无 .. 越界且 realpath 落在受管根目录白名单内。
 */
export function validateLogDir(rawPath, { env = process.env } = {}) {
  if (rawPath === undefined || rawPath === null) return "";
  if (typeof rawPath !== "string") {
    throw makeConfigError("CONFIG_LOG_DIR_FORBIDDEN", "runtime.logDir 必须是字符串");
  }
  const trimmed = rawPath.trim();
  if (!trimmed) return "";

  if (!path.isAbsolute(trimmed)) {
    throw makeConfigError("CONFIG_LOG_DIR_FORBIDDEN", `logDir 必须是绝对路径（收到：${trimmed}），或留空走默认 ~/.team-work/logs`);
  }
  if (trimmed.split(/[\\/]+/).includes("..")) {
    throw makeConfigError("CONFIG_LOG_DIR_FORBIDDEN", `logDir 禁止包含 '..' 越界路径段：${trimmed}`);
  }

  let realTarget;
  try {
    realTarget = resolveRealPathWithTail(trimmed);
  } catch (err) {
    throw makeConfigError("CONFIG_LOG_DIR_FORBIDDEN", `无法解析 logDir 路径（${String(err?.message ?? err)}）`);
  }

  const allowedRoots = resolveAllowedLogRoots(env);
  const allowed = allowedRoots.some((root) => realTarget === root || realTarget.startsWith(root + path.sep));
  if (!allowed) {
    throw makeConfigError(
      "CONFIG_LOG_DIR_FORBIDDEN",
      `logDir 仅允许落在受管目录白名单内（~/.team-work/、PLUGIN_DATA 或系统临时目录），禁止写入业务仓库：${trimmed}`,
    );
  }
  return trimmed;
}

export function validateConfig(input, { env = process.env } = {}) {
  if (!isPlainObject(input)) {
    throw makeConfigError("CONFIG_INVALID", "配置根节点必须是 JSON 对象");
  }
  for (const k of Object.keys(input)) {
    if (!["schemaVersion", "runtime", "agyTiers"].includes(k)) {
      throw makeConfigError("CONFIG_INVALID", `配置含未知顶层键：${k}`);
    }
  }
  const schemaVersion = input.schemaVersion ?? 1;
  if (schemaVersion !== 1) {
    throw makeConfigError("CONFIG_INVALID", `不支持的 schemaVersion：${schemaVersion}（仅支持 1）`);
  }

  const rawRuntime = input.runtime ?? {};
  if (!isPlainObject(rawRuntime)) {
    throw makeConfigError("CONFIG_INVALID", "runtime 必须是 JSON 对象");
  }
  for (const k of Object.keys(rawRuntime)) {
    if (!["dshSocketPath", "logDir", "logLevel", "stallThresholdMs"].includes(k)) {
      throw makeConfigError("CONFIG_INVALID", `runtime 含未知配置项：${k}`);
    }
  }

  let dshSocketPath = "";
  if (rawRuntime.dshSocketPath !== undefined && rawRuntime.dshSocketPath !== null) {
    if (typeof rawRuntime.dshSocketPath !== "string") {
      throw makeConfigError("CONFIG_INVALID", "runtime.dshSocketPath 必须是字符串");
    }
    dshSocketPath = rawRuntime.dshSocketPath.trim();
    if (dshSocketPath) {
      if (!path.isAbsolute(dshSocketPath) || dshSocketPath.split(/[\\/]+/).includes("..")) {
        throw makeConfigError("CONFIG_INVALID", `runtime.dshSocketPath 必须是无 '..' 的绝对路径：${dshSocketPath}`);
      }
      if (Buffer.byteLength(dshSocketPath, "utf8") > MACOS_SUN_PATH_SAFE_MAX) {
        throw makeConfigError("CONFIG_INVALID", `runtime.dshSocketPath 字节长度不能超过 ${MACOS_SUN_PATH_SAFE_MAX}`);
      }
    }
  }

  const logDir = validateLogDir(rawRuntime.logDir, { env });

  const rawLevel = typeof rawRuntime.logLevel === "string" && rawRuntime.logLevel.trim()
    ? rawRuntime.logLevel.trim().toLowerCase()
    : "info";
  if (!VALID_LOG_LEVELS.has(rawLevel)) {
    throw makeConfigError("CONFIG_INVALID", `runtime.logLevel 仅支持 off | info | debug（收到：${rawLevel}）`);
  }

  let stallThresholdMs = DEFAULT_STALL_MS;
  if (rawRuntime.stallThresholdMs !== undefined && rawRuntime.stallThresholdMs !== null && rawRuntime.stallThresholdMs !== "") {
    const parsed = Number(rawRuntime.stallThresholdMs);
    if (!Number.isInteger(parsed) || parsed < MIN_STALL_MS || parsed > MAX_STALL_MS) {
      throw makeConfigError(
        "CONFIG_INVALID",
        `runtime.stallThresholdMs 必须是 [${MIN_STALL_MS}, ${MAX_STALL_MS}] 区间内的整数`,
      );
    }
    stallThresholdMs = parsed;
  }

  const rawAgyTiers = input.agyTiers ?? {};
  if (!isPlainObject(rawAgyTiers)) {
    throw makeConfigError("CONFIG_INVALID", "agyTiers 必须是 JSON 对象");
  }
  for (const k of Object.keys(rawAgyTiers)) {
    if (!VALID_TIERS.includes(k)) {
      throw makeConfigError("CONFIG_INVALID", `agyTiers 含未知档位键：${k}（仅允许 junior / senior / expert）`);
    }
  }

  const agyTiers = { junior: [], senior: [], expert: [] };
  for (const tier of VALID_TIERS) {
    const rawList = rawAgyTiers[tier];
    if (rawList === undefined || rawList === null) continue;
    if (!Array.isArray(rawList)) {
      throw makeConfigError("CONFIG_INVALID", `agyTiers.${tier} 必须是数组`);
    }
    const seen = new Set();
    for (let i = 0; i < rawList.length; i++) {
      const entry = rawList[i];
      let model = "";
      let family = "";
      if (typeof entry === "string") {
        model = entry.trim();
        family = deriveModelFamily(model);
      } else if (isPlainObject(entry)) {
        for (const k of Object.keys(entry)) {
          if (k === "effort" && entry.effort !== undefined && entry.effort !== null && String(entry.effort).trim() !== "") {
            throw makeConfigError(
              "AGY_EFFORT_UNSUPPORTED",
              `agyTiers.${tier}[${i}] 禁止独立 effort 字段（请直接选择带强度后缀的精确 AGY model ID）`,
            );
          }
          if (!["model", "family", "effort"].includes(k)) {
            throw makeConfigError("CONFIG_INVALID", `agyTiers.${tier}[${i}] 含未知字段：${k}`);
          }
        }
        model = typeof entry.model === "string" ? entry.model.trim() : "";
        family = typeof entry.family === "string" && entry.family.trim()
          ? entry.family.trim()
          : deriveModelFamily(model);
      } else {
        throw makeConfigError("CONFIG_INVALID", `agyTiers.${tier}[${i}] 必须是模型字符串或 { model, family } 对象`);
      }

      if (!model) {
        throw makeConfigError("CONFIG_INVALID", `agyTiers.${tier}[${i}].model 不能为空`);
      }
      if (seen.has(model)) continue;
      seen.add(model);
      agyTiers[tier].push({ model, family });
    }
  }

  return {
    schemaVersion: 1,
    runtime: {
      dshSocketPath,
      logDir,
      logLevel: rawLevel,
      stallThresholdMs,
    },
    agyTiers,
  };
}

async function atomicWriteJson(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await fsp.rename(tmpPath, filePath);
  await fsp.chmod(filePath, 0o600).catch(() => {});
}

export function createConfigStore({
  env = process.env,
  configPath,
  runtimeSettingsPath,
  writeRuntimeSettingsFn,
  logger,
} = {}) {
  const targetConfigPath = configPath?.trim() || resolveConfigPath(env);
  const targetRuntimeSettingsPath = runtimeSettingsPath?.trim() || resolveRuntimeSettingsPath(env);

  let config = cloneDefaultConfig();
  let exists = false;
  let corrupt = null;
  let updatedAt = null;
  let writeChain = Promise.resolve();

  function loadInitialSync() {
    try {
      const raw = fs.readFileSync(targetConfigPath, "utf8");
      exists = true;
      const parsed = JSON.parse(raw);
      config = validateConfig(parsed, { env });
      corrupt = null;
      try {
        updatedAt = fs.statSync(targetConfigPath).mtime.toISOString();
      } catch {}
    } catch (err) {
      if (err?.code === "ENOENT") {
        exists = false;
        corrupt = null;
        config = cloneDefaultConfig();
        return;
      }
      exists = true;
      config = cloneDefaultConfig();
      corrupt = {
        code: "CONFIG_CORRUPT",
        message: `配置文件 ${targetConfigPath} 损坏或格式非法（${String(err?.message ?? err)}）；已保护原文件不静默覆盖`,
      };
    }
  }

  loadInitialSync();

  function resolveEffectiveRuntime() {
    const home = env?.HOME?.trim() || os.homedir();
    const defaultLogDir = env?.TWR_LOG_DIR?.trim() || path.join(home, ".team-work", "logs");
    const envLevel = env?.TWR_LOG_LEVEL?.trim()?.toLowerCase();
    const defaultLevel = VALID_LOG_LEVELS.has(envLevel) ? envLevel : "info";
    const envStall = Number(env?.TWR_STALL_MS);
    const defaultStall = Number.isFinite(envStall) && envStall >= MIN_STALL_MS && envStall <= MAX_STALL_MS
      ? Math.round(envStall)
      : DEFAULT_STALL_MS;

    const explicitSocket = config.runtime.dshSocketPath?.trim();
    const explicitLogDir = config.runtime.logDir?.trim();
    // 注意：若 config.json 尚未落盘且未保存过，runtime 字段沿用 env 或默认；一旦保存过则配置中心为权威
    const effectiveLevel = exists && !corrupt ? config.runtime.logLevel : defaultLevel;
    const effectiveStall = exists && !corrupt ? config.runtime.stallThresholdMs : defaultStall;

    return {
      dshSocketPath: explicitSocket || env?.TWR_ACP_SOCKET?.trim() || "",
      logDir: explicitLogDir || defaultLogDir,
      logLevel: effectiveLevel,
      stallThresholdMs: effectiveStall,
    };
  }

  async function syncRuntimeSettingsBestEffort(effectiveRuntime) {
    const payload = {
      schemaVersion: 1,
      logDir: effectiveRuntime.logDir,
      logLevel: effectiveRuntime.logLevel,
      updatedAt: new Date().toISOString(),
    };
    if (typeof writeRuntimeSettingsFn === "function") {
      await writeRuntimeSettingsFn(targetRuntimeSettingsPath, payload);
      return;
    }
    await atomicWriteJson(targetRuntimeSettingsPath, payload);
  }

  async function init() {
    if (exists && !corrupt) {
      await syncRuntimeSettingsBestEffort(resolveEffectiveRuntime()).catch((err) => {
        logger?.info?.("config-runtime-sync-warn", { detail: String(err?.message ?? err) });
      });
    }
    return getState();
  }

  function save(nextInput, { forceOverwrite = false } = {}) {
    const job = writeChain.catch(() => {}).then(async () => {
      if (corrupt && !forceOverwrite) {
        throw makeConfigError("CONFIG_CORRUPT", corrupt.message);
      }
      const validated = validateConfig(nextInput, { env });
      await atomicWriteJson(targetConfigPath, validated);
      config = validated;
      exists = true;
      corrupt = null;
      updatedAt = new Date().toISOString();

      const effectiveRuntime = resolveEffectiveRuntime();
      const warnings = [];
      try {
        await syncRuntimeSettingsBestEffort(effectiveRuntime);
      } catch (err) {
        const msg = `主配置已保存，但同步 Sidecar 日志快照 ${targetRuntimeSettingsPath} 失败：${String(err?.message ?? err)}`;
        warnings.push(msg);
        logger?.info?.("config-runtime-sync-warn", { detail: msg });
      }

      return {
        ok: true,
        config: structuredClone(config),
        effectiveRuntime,
        configPath: targetConfigPath,
        runtimeSettingsPath: targetRuntimeSettingsPath,
        updatedAt,
        warnings,
      };
    });
    writeChain = job.catch(() => {});
    return job;
  }

  function getState() {
    return {
      exists,
      corrupt,
      configPath: targetConfigPath,
      runtimeSettingsPath: targetRuntimeSettingsPath,
      updatedAt,
      config: structuredClone(config),
      effectiveRuntime: resolveEffectiveRuntime(),
    };
  }

  function getAgyTiers() {
    return structuredClone(config.agyTiers);
  }

  function getStallMs() {
    return resolveEffectiveRuntime().stallThresholdMs;
  }

  function getLogConfig() {
    const eff = resolveEffectiveRuntime();
    return { logDir: eff.logDir, logLevel: eff.logLevel };
  }

  function resolveSocketCandidates() {
    const home = env?.HOME?.trim() || os.homedir();
    const dshHome = env?.DSH_HOME?.trim() || path.join(home, ".dsh");
    const out = [];
    const customSocket = config.runtime.dshSocketPath?.trim();
    if (customSocket) out.push(customSocket);
    else if (env?.TWR_ACP_SOCKET?.trim()) out.push(env.TWR_ACP_SOCKET.trim());
    out.push(path.join(dshHome, "acp-desktop.sock"));
    out.push(path.join(dshHome, "acp-web.sock"));
    return [...new Set(out)];
  }

  return {
    configPath: targetConfigPath,
    runtimeSettingsPath: targetRuntimeSettingsPath,
    init,
    save,
    getState,
    getConfig: () => structuredClone(config),
    getAgyTiers,
    getStallMs,
    getLogConfig,
    resolveSocketCandidates,
  };
}
