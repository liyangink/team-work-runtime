import crypto from "node:crypto";
import path from "node:path";
import {
  appendMemberStreamEvent,
  assertSessionOwner,
  bindSessionOwner,
  markMemberConvRunning,
  markMemberConvSettled,
  readDirectInflight,
  readDirectResult,
  readPanelSessions,
  removeDirectBatch,
  upsertDirectBatch,
  upsertPanelSession,
  writeDirectResult,
} from "./panel-projection.mjs";

const DEFAULT_STALL_MS = 10 * 60 * 1000;
const DEFAULT_WATCHDOG_MS = 60_000;
const DEFAULT_AGY_POLL_INITIAL_MS = 1500;
const DEFAULT_AGY_POLL_BACKOFF_MS = 3000;
const DEFAULT_AGY_NOT_STARTED_MS = 60_000;
const MAX_BATCH_TASKS = 8;
const DEFAULT_LAUNCH_CONCURRENCY = 4;
const PREVIEW_MAX_BYTES = 600;
const VALID_TIERS = ["junior", "senior", "expert"];

function makeEngineError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function sanitizePreview(text, maxBytes = PREVIEW_MAX_BYTES) {
  if (typeof text !== "string") return "";
  const cleaned = text
    .replace(/\b(?:Bearer|token|api[_-]?key|secret|password|csrf)\b[=:\s]+\S+/gi, "[REDACTED]")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim();
  const buf = Buffer.from(cleaned, "utf8");
  if (buf.length <= maxBytes) return cleaned;
  let end = Math.max(0, maxBytes - 3);
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8") + "...";
}

function deriveFamily(model) {
  const m = String(model || "").trim().toLowerCase();
  if (m.startsWith("claude")) return "claude";
  if (m.startsWith("gemini")) return "gemini";
  if (m.startsWith("gpt")) return "gpt";
  return m.split(/[-_]/)[0] || "unknown";
}

function normalizeDshTierPool(rawEntry) {
  if (!rawEntry) return [];
  const arr = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
  return arr
    .filter((c) => c && typeof c.provider === "string" && c.provider.trim() && typeof c.model === "string" && c.model.trim())
    .map((c) => ({
      provider: c.provider.trim(),
      model: c.model.trim(),
      family: typeof c.family === "string" && c.family.trim() ? c.family.trim() : deriveFamily(c.model),
      ...(typeof c.effort === "string" && c.effort.trim() ? { effort: c.effort.trim() } : {}),
    }));
}

function normalizeAgyTierPool(rawEntry) {
  if (!rawEntry) return [];
  const arr = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
  return arr
    .filter((c) => c && typeof c.model === "string" && c.model.trim())
    .map((c) => ({
      provider: "agy",
      model: c.model.trim(),
      family: typeof c.family === "string" && c.family.trim() ? c.family.trim() : deriveFamily(c.model),
    }));
}

export function mergeTierPools(dshTiers = {}, agyTiers = {}) {
  const merged = {};
  for (const tier of VALID_TIERS) {
    const dshPool = normalizeDshTierPool(dshTiers?.[tier]);
    const agyPool = normalizeAgyTierPool(agyTiers?.[tier]);
    const seen = new Set();
    const combined = [];
    for (const item of [...dshPool, ...agyPool]) {
      const k = `${item.provider}|${item.model}|${item.effort ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      combined.push(item);
    }
    merged[tier] = combined;
  }
  return merged;
}

function formatModelLabel(modelRef) {
  if (!modelRef) return "";
  const base = modelRef.provider === "agy" ? modelRef.modelName : `${modelRef.provider}/${modelRef.modelName}`;
  return modelRef.effort ? `${base}@${modelRef.effort}` : base;
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function nextWorker() {
    while (true) {
      const cur = idx++;
      if (cur >= items.length) return;
      results[cur] = await worker(items[cur], cur);
    }
  }
  const count = Math.min(limit, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, () => nextWorker()));
  return results;
}

/**
 * 公共跨平台执行引擎：被方向 A（纯异构 4 工具）与方向 B（Step 3 tw-dispatch）共用。
 */
export function createExecutionEngine({
  dshPlatform,
  agyPlatform,
  notifier,
  logger,
  getAgyTiers = () => ({ junior: [], senior: [], expert: [] }),
  getStallMs,
  watchdogIntervalMs = DEFAULT_WATCHDOG_MS,
  agyPollInitialMs = DEFAULT_AGY_POLL_INITIAL_MS,
  agyPollBackoffMs = DEFAULT_AGY_POLL_BACKOFF_MS,
  agyNotStartedTimeoutMs = DEFAULT_AGY_NOT_STARTED_MS,
  launchConcurrency = DEFAULT_LAUNCH_CONCURRENCY,
  env = process.env,
} = {}) {
  const activeBatches = new Map();
  const agyPollers = new Map(); // sessionId -> { timer, stopped }
  const memberProgressCache = new Map(); // sessionId -> { turnActive, startedAtMs, lastProgressAt, stepCount, currentAction, recentActions }
  let watchdogTimer = null;
  let closing = false;
  let cachedAgyModels = [];

  function resolveEffectiveStallMs() {
    if (typeof getStallMs === "function") {
      const val = Number(getStallMs());
      if (Number.isFinite(val) && val >= 10_000) return val;
    }
    const envVal = Number(env?.TWR_STALL_MS);
    if (Number.isFinite(envVal) && envVal >= 10_000) return envVal;
    return DEFAULT_STALL_MS;
  }

  function stopWatchdogIfIdle() {
    if (activeBatches.size === 0 && watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function ensureWatchdogStarted() {
    if (watchdogTimer || watchdogIntervalMs <= 0 || activeBatches.size === 0) return;
    watchdogTimer = setInterval(() => {
      const now = Date.now();
      const stallMs = resolveEffectiveStallMs();
      for (const batch of activeBatches.values()) {
        for (const item of batch.items) {
          if (item.status !== "running" || item.stalledWarned) continue;
          const slot = item.platform === "dsh" ? dshPlatform?.getCachedProgress?.(item.sessionId) : null;
          const lastEventAt = slot?.idleMs !== undefined ? now - slot.idleMs : (item.lastProgressAt ?? item.startedAtMs);
          const idleMs = Math.max(0, now - lastEventAt);
          if (idleMs < stallMs) continue;
          item.stalledWarned = true;
          const idleSec = Math.round(idleMs / 1000);
          logger?.info?.("agent-batch-stalled", {
            sessionId: item.sessionId,
            detail: { batchId: batch.batchId, platform: item.platform, idleSec },
          });
          if (batch.leadConversationId) {
            void Promise.resolve(
              notifier?.notify?.({
                event: "agent-batch-stalled",
                batchId: batch.batchId,
                projectRoot: batch.projectRoot,
                conversationId: batch.leadConversationId,
                sessionId: item.sessionId,
                platform: item.platform,
                title: item.title,
                idleSec,
                currentAction: item.lastActivity || slot?.currentAction || "",
              }),
            ).catch(() => {});
          }
        }
      }
    }, watchdogIntervalMs);
    watchdogTimer.unref?.();
  }

  function stopAgyPoller(sessionId) {
    const entry = agyPollers.get(sessionId);
    if (!entry) return;
    entry.stopped = true;
    if (entry.timer) clearTimeout(entry.timer);
    agyPollers.delete(sessionId);
  }

  async function finalizeBatchIfComplete(batch) {
    const allSettled = batch.items.every((item) => item.status !== "running");
    if (!allSettled || batch.finalized) return;
    batch.finalized = true;
    activeBatches.delete(batch.batchId);
    stopWatchdogIfIdle();
    await removeDirectBatch(batch.batchId, { env }).catch(() => {});

    const allExplicitCancelled = batch.items.length > 0 && batch.items.every((i) => i.explicitCancelled);
    if (!allExplicitCancelled && batch.leadConversationId) {
      await Promise.resolve(
        notifier?.notify?.({
          event: "agent-batch-settled",
          batchId: batch.batchId,
          projectRoot: batch.projectRoot,
          conversationId: batch.leadConversationId,
          results: batch.items.map((i) => ({
            sessionId: i.sessionId,
            platform: i.platform,
            model: i.model,
            title: i.title,
            status: i.status,
            ...(i.error ? { error: i.error } : {}),
            ...(i.lastReplyPreview ? { lastReplyPreview: i.lastReplyPreview } : {}),
          })),
        }),
      ).catch((err) => {
        logger?.info?.("agent-batch-wake-failed", { detail: String(err?.message ?? err) });
      });
    }
  }

  async function settleMember(batch, item, {
    status,
    error = null,
    lastText = "",
    lastReplyPreview = "",
    lastTextTruncated = false,
    stepCount,
    lastActivity,
    explicitCancelled = false,
  }) {
    if (item.status !== "running") return;
    stopAgyPoller(item.sessionId);
    item.status = status;
    item.error = error;
    item.explicitCancelled = explicitCancelled;
    item.settledAt = new Date().toISOString();
    if (typeof stepCount === "number") item.stepCount = stepCount;
    if (typeof lastActivity === "string" && lastActivity) item.lastActivity = lastActivity;

    const preview = lastReplyPreview || (lastText ? sanitizePreview(lastText) : "");
    item.lastReplyPreview = preview;

    if (lastText) {
      await writeDirectResult({
        sessionId: item.sessionId,
        platform: item.platform,
        text: lastText,
        truncated: lastTextTruncated,
        env,
      }).catch(() => {});
    }

    await upsertPanelSession(
      {
        sessionId: item.sessionId,
        leadConversationId: batch.leadConversationId,
        mode: "direct",
        platform: item.platform,
        batchId: batch.batchId,
        task: null,
        role: null,
        package: null,
        model: item.model,
        effort: item.effort ?? null,
        title: item.title,
        status,
        stepCount: item.stepCount ?? 0,
        lastActivity: item.lastActivity || (status === "done" ? "已完成" : status === "cancelled" ? "已取消" : "失败"),
        lastReplyPreview: preview || undefined,
        settledAt: item.settledAt,
      },
      { env },
    ).catch(() => {});

    if (item.platform === "agy") {
      await markMemberConvSettled({ sessionId: item.sessionId, status, env }).catch(() => {});
    }

    await finalizeBatchIfComplete(batch);
  }

  function updateMemberProgressCache(sessionId, patch = {}) {
    if (!sessionId) return;
    const prev = memberProgressCache.get(sessionId) ?? {
      turnActive: true,
      startedAtMs: Date.now(),
      lastProgressAt: Date.now(),
      stepCount: 0,
      currentAction: null,
      recentActions: [],
    };
    const nextAction = typeof patch.currentAction === "string" && patch.currentAction.trim()
      ? patch.currentAction.trim()
      : prev.currentAction;
    const recentActions = [...prev.recentActions];
    if (typeof patch.currentAction === "string" && patch.currentAction.trim()) {
      if (recentActions[recentActions.length - 1] !== nextAction) {
        recentActions.push(nextAction);
        if (recentActions.length > 5) recentActions.shift();
      }
    }
    memberProgressCache.set(sessionId, {
      ...prev,
      ...patch,
      currentAction: nextAction,
      recentActions,
    });
  }

  /**
   * 公共 AGY 双条件轮询内核：供方向 A 批次与方向 B（TWR / 启动恢复）共用。
   */
  function startAgyPollingLoop({
    sessionId,
    baselineStepCount = 0,
    baselineAssistantCount = 0,
    turnStartedAt = Date.now(),
    initialStepCount = baselineStepCount,
    isActive = () => true,
    onSample,
    onSettle,
  }) {
    stopAgyPoller(sessionId);
    const state = {
      stopped: false,
      timer: null,
      polls: 0,
      consecutiveErrors: 0,
      sawRunning: false,
      stepCount: initialStepCount,
      lastProgressAt: Date.now(),
      lastActivity: "",
    };
    agyPollers.set(sessionId, state);

    const scheduleNext = () => {
      if (state.stopped || closing || !isActive()) return;
      const delay = state.polls < 5 ? agyPollInitialMs : agyPollBackoffMs;
      state.timer = setTimeout(() => {
        void pollOnce();
      }, delay);
      state.timer.unref?.();
    };

    const pollOnce = async () => {
      if (state.stopped || closing || !isActive()) return;
      state.polls += 1;
      try {
        const res = await agyPlatform.inspectSession(sessionId, { includeLastReply: true });
        state.consecutiveErrors = 0;

        if (!res.exists) {
          if (state.sawRunning || Date.now() - turnStartedAt >= agyNotStartedTimeoutMs) {
            stopAgyPoller(sessionId);
            await onSettle({
              status: "failed",
              error: "AGY_SESSION_MISSING: 对话已不存在",
              stepCount: state.stepCount,
              lastActivity: "对话不存在",
            });
            return;
          }
          scheduleNext();
          return;
        }

        if (res.running || res.runState === "RUN_STATE_RUNNING") {
          state.sawRunning = true;
        }
        if (typeof res.stepCount === "number" && res.stepCount > state.stepCount) {
          state.lastProgressAt = Date.now();
        }
        if (typeof res.stepCount === "number") state.stepCount = res.stepCount;
        if (res.lastActivity) state.lastActivity = res.lastActivity;

        await onSample?.({
          res,
          sawRunning: state.sawRunning,
          stepCount: state.stepCount,
          lastProgressAt: state.lastProgressAt,
          lastActivity: state.lastActivity,
        });

        const isIdle = res.runState === "RUN_STATE_IDLE";
        const hasAssistantAdvance = Number(res.assistantCount || 0) > baselineAssistantCount;
        const hasStepAfterRun = Boolean(state.sawRunning) && Number(res.stepCount || 0) > baselineStepCount;

        if (isIdle && (hasAssistantAdvance || hasStepAfterRun)) {
          stopAgyPoller(sessionId);
          await onSettle({
            status: "done",
            lastText: res.lastReplyFull || res.lastReplyPreview || "",
            lastReplyPreview: res.lastReplyPreview || "",
            lastTextTruncated: Boolean(res.lastReplyTruncated),
            stepCount: res.stepCount,
            lastActivity: res.lastActivity || "已完成",
          });
          return;
        }

        const noProgressYet =
          !state.sawRunning &&
          Number(res.stepCount || 0) <= baselineStepCount &&
          Number(res.assistantCount || 0) <= baselineAssistantCount;
        if (noProgressYet && Date.now() - turnStartedAt >= agyNotStartedTimeoutMs) {
          stopAgyPoller(sessionId);
          await onSettle({
            status: "failed",
            error: "AGY_TURN_NOT_STARTED: 超过等待上限仍未观测到执行启动或步数变化",
            stepCount: state.stepCount,
            lastActivity: "启动超时",
          });
          return;
        }
      } catch (err) {
        state.consecutiveErrors += 1;
        if (state.consecutiveErrors >= 5) {
          stopAgyPoller(sessionId);
          await onSettle({
            status: "failed",
            error: `AGY_STATUS_ERROR: ${String(err?.message ?? err)}`,
            stepCount: state.stepCount,
            lastActivity: "状态查询失败",
          });
          return;
        }
      }
      scheduleNext();
    };

    scheduleNext();
  }

  function startAgyPoller(batch, item) {
    startAgyPollingLoop({
      sessionId: item.sessionId,
      baselineStepCount: item.baselineStepCount ?? 0,
      baselineAssistantCount: item.baselineAssistantCount ?? 0,
      turnStartedAt: item.turnStartedAt ?? Date.now(),
      initialStepCount: item.stepCount ?? 0,
      isActive: () => item.status === "running",
      onSample: async ({ res, sawRunning, stepCount, lastProgressAt, lastActivity }) => {
        item.sawRunning = sawRunning;
        item.stepCount = stepCount;
        item.lastProgressAt = lastProgressAt;
        if (lastActivity) item.lastActivity = lastActivity;
        await upsertPanelSession(
          {
            sessionId: item.sessionId,
            leadConversationId: batch.leadConversationId,
            stepCount: item.stepCount,
            lastActivity: item.lastActivity || (res.running ? "运行中" : "排队中"),
          },
          { env },
        ).catch(() => {});
      },
      onSettle: async (outcome) => {
        await settleMember(batch, item, outcome);
      },
    });
  }

  async function listModels({ refresh = false } = {}) {
    const [dshRes, agyRes] = await Promise.allSettled([
      dshPlatform ? dshPlatform.readPlatformTiers() : Promise.reject(makeEngineError("DSH_OFFLINE", "未配置 DSH 平台")),
      agyPlatform ? agyPlatform.listModels({ force: Boolean(refresh) }) : Promise.reject(makeEngineError("SIDECAR_UNAVAILABLE", "未配置 AGY 平台")),
    ]);

    let dsh;
    let dshCorruptError = null;
    if (dshRes.status === "fulfilled") {
      dsh = {
        connected: true,
        profile: dshRes.value.profile ?? "unresolved",
        tiers: dshRes.value.tiers ?? {},
        warning: null,
      };
    } else {
      const err = dshRes.reason;
      if (err?.code === "DSH_CONFIG_CORRUPT") {
        dshCorruptError = err;
        dsh = {
          connected: true,
          profile: null,
          tiers: {},
          error: { code: "DSH_CONFIG_CORRUPT", message: String(err.message ?? err) },
        };
      } else {
        dsh = {
          connected: false,
          profile: null,
          tiers: {},
          warning: String(err?.message ?? err),
        };
      }
    }

    let agy;
    const configuredAgyTiers = getAgyTiers() ?? { junior: [], senior: [], expert: [] };
    if (agyRes.status === "fulfilled") {
      cachedAgyModels = Array.isArray(agyRes.value.models) ? agyRes.value.models : [];
      agy = {
        connected: true,
        models: cachedAgyModels,
        configuredTiers: configuredAgyTiers,
        warning: null,
      };
    } else {
      agy = {
        connected: false,
        models: cachedAgyModels,
        configuredTiers: configuredAgyTiers,
        warning: String(agyRes.reason?.message ?? agyRes.reason),
      };
    }

    const mergedTiers = mergeTierPools(dsh.tiers, configuredAgyTiers);
    if (dshCorruptError) {
      return {
        ok: false,
        code: "DSH_CONFIG_CORRUPT",
        message: String(dshCorruptError.message ?? dshCorruptError),
        dsh,
        agy,
        mergedTiers,
      };
    }
    return { ok: true, dsh, agy, mergedTiers };
  }

  async function ensureAgyModelsLoaded() {
    if (cachedAgyModels.length > 0 || !agyPlatform) return cachedAgyModels;
    try {
      const res = await agyPlatform.listModels({ force: false });
      cachedAgyModels = Array.isArray(res?.models) ? res.models : [];
    } catch {}
    return cachedAgyModels;
  }

  async function resolveTaskTarget(task, { mergedTiers, usedFamiliesByTier }) {
    const rawModel = typeof task?.model === "string" ? task.model.trim() : "";
    const explicitPlatform = typeof task?.platform === "string" && task.platform.trim()
      ? task.platform.trim().toLowerCase()
      : "";
    const explicitEffort = typeof task?.effort === "string" && task.effort.trim()
      ? task.effort.trim()
      : "";

    if (!rawModel) {
      throw makeEngineError("INVALID_MODEL_SPEC", "task.model 必须是非空字符串");
    }
    if (explicitPlatform && explicitPlatform !== "dsh" && explicitPlatform !== "agy") {
      throw makeEngineError("INVALID_MODEL_SPEC", `未知 platform：${explicitPlatform}（仅支持 dsh 或 agy）`);
    }

    if (rawModel.startsWith("tier:")) {
      const tier = rawModel.slice("tier:".length).trim().toLowerCase();
      if (!VALID_TIERS.includes(tier)) {
        throw makeEngineError("INVALID_MODEL_SPEC", `未知档位：${rawModel}（仅支持 junior/senior/expert）`);
      }
      const pool = (mergedTiers?.[tier] || []).filter((item) => {
        if (!explicitPlatform) return true;
        return explicitPlatform === "agy" ? item.provider === "agy" : item.provider !== "agy";
      });
      if (pool.length === 0) {
        throw makeEngineError(
          "TIER_UNRESOLVED",
          `档位 ${tier} 在当前${explicitPlatform || "双"}平台均无可用候选模型（请先配置模型池或显式传入具体 model）`,
        );
      }
      const used = usedFamiliesByTier.get(tier) ?? [];
      const picked = pool.find((c) => !used.includes(c.family)) ?? pool[0];
      used.push(picked.family);
      usedFamiliesByTier.set(tier, used);

      const resolvedPlatform = picked.provider === "agy" ? "agy" : "dsh";
      if (resolvedPlatform === "agy" && (explicitEffort || picked.effort)) {
        throw makeEngineError("AGY_EFFORT_UNSUPPORTED", "AGY 模型不支持独立 effort 参数，请使用带强度后缀的模型 ID");
      }
      const finalEffort = explicitEffort || picked.effort;
      return {
        platform: resolvedPlatform,
        modelRef: {
          provider: picked.provider,
          modelName: picked.model,
          family: picked.family,
          ...(finalEffort ? { effort: finalEffort } : {}),
        },
      };
    }

    let baseModel = rawModel;
    let parsedEffort = "";
    const atIdx = rawModel.lastIndexOf("@");
    if (atIdx > 0 && atIdx < rawModel.length - 1) {
      baseModel = rawModel.slice(0, atIdx).trim();
      parsedEffort = rawModel.slice(atIdx + 1).trim();
    }
    if (parsedEffort && explicitEffort && parsedEffort !== explicitEffort) {
      throw makeEngineError("INVALID_MODEL_SPEC", `模型字符串 @effort (${parsedEffort}) 与显式 effort (${explicitEffort}) 冲突`);
    }
    const effectiveEffort = explicitEffort || parsedEffort;

    let resolvedPlatform = explicitPlatform;
    if (!resolvedPlatform) {
      const agyList = await ensureAgyModelsLoaded();
      if (agyList.some((m) => m.id === baseModel)) {
        resolvedPlatform = "agy";
      } else if (baseModel.includes("/")) {
        resolvedPlatform = "dsh";
      } else {
        throw makeEngineError(
          "MODEL_PLATFORM_AMBIGUOUS",
          `无法判定模型 ${baseModel} 所属平台：请显式指定 platform ("dsh" | "agy")，或 DSH 传 <provider>/<model>、AGY 传 agent-models 返回的 <model-id>`,
        );
      }
    }

    if (resolvedPlatform === "agy") {
      if (effectiveEffort) {
        throw makeEngineError(
          "AGY_EFFORT_UNSUPPORTED",
          `AGY 平台不支持独立 effort 参数（${effectiveEffort}）；请改用带强度后缀的确切 AGY <model-id>`,
        );
      }
      return {
        platform: "agy",
        modelRef: { provider: "agy", modelName: baseModel, family: deriveFamily(baseModel) },
      };
    }

    const slashIdx = baseModel.indexOf("/");
    if (slashIdx <= 0 || slashIdx >= baseModel.length - 1) {
      throw makeEngineError("INVALID_MODEL_SPEC", `DSH 模型必须采用 <provider>/<modelName> 格式：收到 ${baseModel}`);
    }
    const provider = baseModel.slice(0, slashIdx).trim();
    const modelName = baseModel.slice(slashIdx + 1).trim();
    return {
      platform: "dsh",
      modelRef: {
        provider,
        modelName,
        family: deriveFamily(modelName),
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
      },
    };
  }

  async function spawnBatch({ projectRoot, tasks, leadConversationId = null }) {
    if (typeof projectRoot !== "string" || !path.isAbsolute(projectRoot.trim())) {
      throw makeEngineError("USAGE", "projectRoot 必须是绝对路径");
    }
    if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > MAX_BATCH_TASKS) {
      throw makeEngineError("USAGE", `tasks 必须是 1 至 ${MAX_BATCH_TASKS} 项的非空数组`);
    }
    const normalizedRoot = path.resolve(projectRoot.trim());
    const hasTierTasks = tasks.some((t) => typeof t?.model === "string" && t.model.trim().startsWith("tier:"));
    let mergedTiers = mergeTierPools({}, getAgyTiers());
    if (hasTierTasks) {
      const modelsInfo = await listModels({ refresh: false });
      if (modelsInfo.ok === false && modelsInfo.code === "DSH_CONFIG_CORRUPT") {
        throw makeEngineError("DSH_CONFIG_CORRUPT", modelsInfo.message);
      }
      mergedTiers = modelsInfo.mergedTiers;
    }

    const usedFamiliesByTier = new Map();
    const prepared = [];
    const failures = [];

    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      const title = typeof t?.title === "string" ? t.title.trim() : "";
      const prompt = typeof t?.prompt === "string" ? t.prompt : "";
      if (!title || !prompt.trim()) {
        failures.push({ index: i, title: title || `task-${i + 1}`, code: "INVALID_TASK", message: "title 与 prompt 均不能为空" });
        continue;
      }
      let resolved;
      try {
        resolved = await resolveTaskTarget(t, { mergedTiers, usedFamiliesByTier });
      } catch (err) {
        failures.push({
          index: i,
          title,
          model: t?.model,
          code: err?.code || "MODEL_RESOLVE_ERROR",
          message: String(err?.message ?? err),
        });
        continue;
      }
      if (resolved.platform === "agy" && !leadConversationId) {
        failures.push({
          index: i,
          title,
          model: formatModelLabel(resolved.modelRef),
          platform: "agy",
          code: "LEAD_CONV_UNBOUND",
          message: "派发 AGY 成员必须存在有效的主对话 leadConversationId 绑定（当前缺失 PreToolUse 调用关联）",
        });
        continue;
      }
      prepared.push({ index: i, title, prompt, ...resolved });
    }

    // DSH 预检（免全局 tw CLI）
    const dshPrepared = prepared.filter((p) => p.platform === "dsh");
    let dshPreflightError = null;
    if (dshPrepared.length > 0) {
      try {
        if (!dshPlatform) throw makeEngineError("DSH_OFFLINE", "未注册 DSH 执行平台");
        await dshPlatform.preflight(normalizedRoot, { requireTwCli: false });
      } catch (err) {
        dshPreflightError = err;
      }
    }

    const runnable = [];
    for (const item of prepared) {
      if (item.platform === "dsh" && dshPreflightError) {
        failures.push({
          index: item.index,
          title: item.title,
          model: formatModelLabel(item.modelRef),
          platform: "dsh",
          code: dshPreflightError?.code || "DSH_PREFLIGHT_FAILED",
          message: String(dshPreflightError?.message ?? dshPreflightError),
        });
      } else {
        runnable.push(item);
      }
    }

    if (runnable.length === 0) {
      return {
        ok: false,
        batchId: null,
        nextAction: "fix-and-retry",
        dispatched: [],
        failures,
      };
    }

    const batchId = `b-${crypto.randomBytes(3).toString("hex")}`;
    const batch = {
      batchId,
      projectRoot: normalizedRoot,
      leadConversationId: leadConversationId || null,
      startedAtMs: Date.now(),
      items: [],
      finalized: false,
    };

    const warnings = [];
    if (!leadConversationId) {
      warnings.push("未解析到主对话 leadConversationId（缺少 PreToolUse 关联），本次仅返回 DSH 句柄且结算后不自动唤醒。");
    }

    const launchResults = await runWithConcurrency(runnable, launchConcurrency, async (slot) => {
      const modelLabel = formatModelLabel(slot.modelRef);
      const item = {
        index: slot.index,
        sessionId: null,
        platform: slot.platform,
        model: modelLabel,
        effort: slot.modelRef.effort ?? null,
        title: slot.title,
        status: "running",
        startedAtMs: Date.now(),
        turnStartedAt: Date.now(),
        lastProgressAt: Date.now(),
        baselineStepCount: 0,
        baselineAssistantCount: 0,
        sawRunning: false,
        stepCount: 0,
        lastActivity: "已启动",
        stalledWarned: false,
        error: null,
        lastReplyPreview: "",
        explicitCancelled: false,
      };

      const bindRecords = async (sid) => {
        item.sessionId = sid;
        await bindSessionOwner({
          sessionId: sid,
          leadConversationId: leadConversationId || null,
          platform: slot.platform,
          mode: "direct",
          projectRoot: normalizedRoot,
          env,
        });
        if (slot.platform === "agy") {
          await markMemberConvRunning({
            sessionId: sid,
            leadConversationId,
            platform: "agy",
            mode: "direct",
            env,
          });
        }
        await upsertPanelSession(
          {
            sessionId: sid,
            leadConversationId: leadConversationId || null,
            mode: "direct",
            platform: slot.platform,
            batchId,
            task: null,
            role: null,
            package: null,
            model: modelLabel,
            effort: slot.modelRef.effort ?? null,
            title: slot.title,
            status: "running",
            stepCount: 0,
            lastActivity: "已启动",
            startedAt: new Date(item.startedAtMs).toISOString(),
            settledAt: null,
          },
          { env },
        );
      };

      try {
        if (slot.platform === "dsh") {
          const bound = await dshPlatform.launchOrResume({
            mode: "new",
            cwd: normalizedRoot,
            modelRef: slot.modelRef,
            title: slot.title,
            prompt: slot.prompt,
            onSessionBound: async (sid) => {
              await bindRecords(sid);
              void appendMemberStreamEvent({
                sessionId: sid,
                event: { kind: "prompt", text: slot.prompt, ts: Date.now() },
                env,
              }).catch(() => {});
            },
            onProgress: (progEvt) => {
              const prog = progEvt?.slot;
              item.lastProgressAt = Date.now();
              if (prog?.currentAction) item.lastActivity = prog.currentAction;
              if (progEvt?.event && item.sessionId) {
                void appendMemberStreamEvent({ sessionId: item.sessionId, event: progEvt.event, env }).catch(() => {});
              }
            },
            onSettled: (outcome) => {
              const failed = outcome?.stopReason === "error";
              if (item.sessionId) {
                void appendMemberStreamEvent({
                  sessionId: item.sessionId,
                  event: {
                    kind: "status",
                    status: failed ? "failed" : "done",
                    ...(failed && outcome?.error ? { error: outcome.error } : {}),
                    ts: Date.now(),
                  },
                  env,
                }).catch(() => {});
              }
              void settleMember(batch, item, {
                status: failed ? "failed" : "done",
                error: failed ? (outcome?.error || "DSH 回合异常结束") : null,
                lastText: outcome?.lastText || "",
                lastTextTruncated: Boolean(outcome?.lastTextTruncated),
                lastActivity: failed ? "失败" : "已完成",
              });
            },
          });
          item.sessionId = item.sessionId || bound.sessionId;
        } else {
          if (!agyPlatform) throw makeEngineError("SIDECAR_UNAVAILABLE", "未注册 AGY 执行平台");
          const bound = await agyPlatform.launchOrResume({
            mode: "new",
            leadConversationId,
            modelRef: slot.modelRef,
            title: slot.title,
            prompt: slot.prompt,
            tags: ["twr-direct-member"],
            onSessionBound: bindRecords,
          });
          item.sessionId = item.sessionId || bound.sessionId;
        }
        return { ok: true, item };
      } catch (err) {
        return {
          ok: false,
          failure: {
            index: slot.index,
            title: slot.title,
            model: modelLabel,
            platform: slot.platform,
            code: err?.code || "LAUNCH_FAILED",
            message: String(err?.message ?? err),
          },
        };
      }
    });

    for (const r of launchResults) {
      if (r.ok) batch.items.push(r.item);
      else failures.push(r.failure);
    }

    if (batch.items.length === 0) {
      return {
        ok: false,
        batchId: null,
        nextAction: "fix-and-retry",
        dispatched: [],
        failures,
      };
    }

    activeBatches.set(batchId, batch);
    await upsertDirectBatch(
      {
        batchId,
        projectRoot: normalizedRoot,
        leadConversationId: batch.leadConversationId,
        startedAtMs: batch.startedAtMs,
        items: batch.items.map((i) => ({
          sessionId: i.sessionId,
          platform: i.platform,
          model: i.model,
          effort: i.effort,
          title: i.title,
          startedAtMs: i.startedAtMs,
          turnStartedAt: i.turnStartedAt,
          baselineStepCount: i.baselineStepCount,
          baselineAssistantCount: i.baselineAssistantCount,
        })),
      },
      { env },
    );

    for (const item of batch.items) {
      if (item.platform === "agy") {
        startAgyPoller(batch, item);
      }
    }
    ensureWatchdogStarted();

    // DSH 同步错误回调可能已在启动阶段触发结项，保证不遗漏
    await finalizeBatchIfComplete(batch);

    return {
      ok: true,
      batchId,
      nextAction: "wait-children",
      dispatched: batch.items.map((i) => ({
        ok: true,
        sessionId: i.sessionId,
        platform: i.platform,
        model: i.model,
        title: i.title,
        status: i.status,
      })),
      failures,
      ...(failures.length > 0 ? { partialFailure: true } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  async function followupSession({ sessionId, prompt, projectRoot, leadConversationId = null }) {
    const sid = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!sid) throw makeEngineError("USAGE", "sessionId 不能为空");
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw makeEngineError("USAGE", "prompt 不能为空");
    }

    const owner = await assertSessionOwner(sid, leadConversationId, { env });
    const effectiveRoot = typeof projectRoot === "string" && projectRoot.trim()
      ? path.resolve(projectRoot.trim())
      : owner.projectRoot;
    if (owner.platform === "dsh" && !effectiveRoot) {
      throw makeEngineError("USAGE", "DSH 续聊缺少有效的 projectRoot");
    }

    const batchId = `b-${crypto.randomBytes(3).toString("hex")}`;
    const panelList = await readPanelSessions({ env });
    const prevPanel = panelList.find((p) => p?.sessionId === sid);
    const title = prevPanel?.title || `续聊 ${sid.slice(0, 8)}`;
    const model = prevPanel?.model || owner.platform;
    const effectiveLead = owner.leadConversationId ?? leadConversationId ?? null;

    const item = {
      index: 0,
      sessionId: sid,
      platform: owner.platform,
      model,
      effort: prevPanel?.effort ?? null,
      title,
      status: "running",
      startedAtMs: Date.now(),
      turnStartedAt: Date.now(),
      lastProgressAt: Date.now(),
      baselineStepCount: 0,
      baselineAssistantCount: 0,
      sawRunning: false,
      stepCount: prevPanel?.stepCount ?? 0,
      lastActivity: "续聊中",
      stalledWarned: false,
      error: null,
      lastReplyPreview: "",
      explicitCancelled: false,
    };
    const batch = {
      batchId,
      projectRoot: effectiveRoot || "",
      leadConversationId: effectiveLead,
      startedAtMs: item.startedAtMs,
      items: [item],
      finalized: false,
    };

    if (owner.platform === "dsh") {
      if (!dshPlatform) throw makeEngineError("DSH_OFFLINE", "未注册 DSH 执行平台");
      await dshPlatform.preflight(effectiveRoot, { requireTwCli: false });
      const inspected = await dshPlatform.inspectSession(sid);
      const ownership = inspected?.ownership;
      if (ownership === "active-in-host-ui") {
        throw makeEngineError("DSH_SESSION_BUSY_IN_UI", `DSH 会话 ${sid} 正在宿主 UI 活跃占用中，请先在 DSH 界面暂停或关闭后再续聊`);
      }
      let dshMode;
      if (ownership === "owned-by-connection") {
        if (inspected?.running === true) {
          throw makeEngineError("DSH_SESSION_RUNNING", `DSH 会话 ${sid} 仍在运行中，拒绝向运行中的会话并发续投正文`);
        }
        dshMode = "followup";
      } else if (ownership === "persisted-only") {
        dshMode = "resume";
      } else {
        throw makeEngineError("DSH_SESSION_NOT_FOUND", `DSH 会话 ${sid} 在宿主不可用或不存在（ownership=${ownership || "unknown"}）`);
      }
      await dshPlatform.launchOrResume({
        mode: dshMode,
        cwd: effectiveRoot,
        sessionId: sid,
        title,
        prompt,
        onSessionBound: async () => {
          await upsertPanelSession(
            {
              sessionId: sid,
              leadConversationId: effectiveLead,
              mode: "direct",
              platform: "dsh",
              batchId,
              model,
              title,
              status: "running",
              lastActivity: "续聊中",
              settledAt: null,
            },
            { env },
          );
          void appendMemberStreamEvent({
            sessionId: sid,
            event: { kind: "prompt", text: prompt, ts: Date.now() },
            env,
          }).catch(() => {});
        },
        onProgress: (progEvt) => {
          const prog = progEvt?.slot;
          item.lastProgressAt = Date.now();
          if (prog?.currentAction) item.lastActivity = prog.currentAction;
          if (progEvt?.event) {
            void appendMemberStreamEvent({ sessionId: sid, event: progEvt.event, env }).catch(() => {});
          }
        },
        onSettled: (outcome) => {
          const failed = outcome?.stopReason === "error";
          void appendMemberStreamEvent({
            sessionId: sid,
            event: {
              kind: "status",
              status: failed ? "failed" : "done",
              ...(failed && outcome?.error ? { error: outcome.error } : {}),
              ts: Date.now(),
            },
            env,
          }).catch(() => {});
          void settleMember(batch, item, {
            status: failed ? "failed" : "done",
            error: failed ? (outcome?.error || "DSH 续聊异常结束") : null,
            lastText: outcome?.lastText || "",
            lastTextTruncated: Boolean(outcome?.lastTextTruncated),
            lastActivity: failed ? "失败" : "已完成",
          });
        },
      });
    } else {
      if (!agyPlatform) throw makeEngineError("SIDECAR_UNAVAILABLE", "未注册 AGY 执行平台");
      const before = await agyPlatform.inspectSession(sid, { includeLastReply: false }).catch(() => null);
      if (before?.exists) {
        item.baselineStepCount = Number(before.stepCount || 0);
        item.baselineAssistantCount = Number(before.assistantCount || 0);
        item.stepCount = item.baselineStepCount;
      }
      await agyPlatform.launchOrResume({
        mode: "followup",
        leadConversationId: effectiveLead,
        sessionId: sid,
        prompt,
        onSessionBound: async () => {
          await markMemberConvRunning({
            sessionId: sid,
            leadConversationId: effectiveLead,
            platform: "agy",
            mode: "direct",
            env,
          });
          await upsertPanelSession(
            {
              sessionId: sid,
              leadConversationId: effectiveLead,
              mode: "direct",
              platform: "agy",
              batchId,
              model,
              title,
              status: "running",
              lastActivity: "续聊中",
              settledAt: null,
            },
            { env },
          );
        },
      });
    }

    activeBatches.set(batchId, batch);
    await upsertDirectBatch(
      {
        batchId,
        projectRoot: batch.projectRoot,
        leadConversationId: batch.leadConversationId,
        startedAtMs: batch.startedAtMs,
        items: [
          {
            sessionId: sid,
            platform: item.platform,
            model: item.model,
            effort: item.effort,
            title: item.title,
            startedAtMs: item.startedAtMs,
            turnStartedAt: item.turnStartedAt,
            baselineStepCount: item.baselineStepCount,
            baselineAssistantCount: item.baselineAssistantCount,
          },
        ],
      },
      { env },
    );

    if (item.platform === "agy") startAgyPoller(batch, item);
    ensureWatchdogStarted();
    await finalizeBatchIfComplete(batch);

    return {
      ok: true,
      batchId,
      sessionId: sid,
      platform: item.platform,
      nextAction: "wait-children",
    };
  }

  async function resolveMembersForQuery({ sessionId, batchId, projectRoot, leadConversationId }) {
    if (sessionId) {
      const owner = await assertSessionOwner(sessionId, leadConversationId, { env });
      const active = [...activeBatches.values()]
        .flatMap((b) => b.items.map((item) => ({ batch: b, item })))
        .find((x) => x.item.sessionId === sessionId);
      if (active) {
        return { mode: "single", batch: active.batch, records: [active.item], owner };
      }
      const panel = (await readPanelSessions({ env })).find((p) => p?.sessionId === sessionId);
      return {
        mode: "single",
        batch: null,
        records: [
          panel ?? {
            sessionId,
            leadConversationId: owner.leadConversationId,
            platform: owner.platform,
            model: owner.platform,
            title: sessionId,
            status: "done",
          },
        ],
        owner,
      };
    }

    if (batchId) {
      const activeBatch = activeBatches.get(batchId);
      if (activeBatch) {
        for (const item of activeBatch.items) {
          await assertSessionOwner(item.sessionId, leadConversationId, { env });
        }
        return { mode: "batch", batch: activeBatch, records: activeBatch.items };
      }
      const matched = (await readPanelSessions({ env })).filter((p) => p?.batchId === batchId);
      if (matched.length === 0) {
        throw makeEngineError("BATCH_NOT_FOUND", `找不到批次：${batchId}`);
      }
      for (const rec of matched) {
        await assertSessionOwner(rec.sessionId, leadConversationId, { env });
      }
      return { mode: "batch", batch: null, records: matched };
    }

    if (!leadConversationId) {
      throw makeEngineError("LEAD_CONV_UNBOUND", "缺少主对话 leadConversationId 时禁止按 projectRoot 模糊查询，请指定精确 sessionId 或 batchId");
    }
    const targetRoot = typeof projectRoot === "string" && projectRoot.trim() ? path.resolve(projectRoot.trim()) : "";
    const activeOwned = [...activeBatches.values()]
      .filter((b) => b.leadConversationId === leadConversationId && (!targetRoot || b.projectRoot === targetRoot))
      .sort((a, b) => b.startedAtMs - a.startedAtMs)[0];
    if (activeOwned) {
      return { mode: "batch", batch: activeOwned, records: activeOwned.items };
    }
    const panelOwned = (await readPanelSessions({ leadConversationId, env }))
      .filter((p) => p?.mode === "direct" && p?.batchId)
      .sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
    if (panelOwned.length === 0) {
      throw makeEngineError("BATCH_NOT_FOUND", "当前主对话尚无纯派发成员记录");
    }
    const latestBatchId = panelOwned[0].batchId;
    return {
      mode: "batch",
      batch: null,
      records: panelOwned.filter((p) => p.batchId === latestBatchId),
    };
  }

  async function queryStatus({ sessionId, batchId, projectRoot, action = "status", leadConversationId = null } = {}) {
    if (!sessionId && !batchId && !projectRoot) {
      throw makeEngineError("USAGE", "sessionId、batchId 与 projectRoot 至少提供一个");
    }
    const resolved = await resolveMembersForQuery({ sessionId, batchId, projectRoot, leadConversationId });
    const records = resolved.records;

    if (action === "status") {
      const members = await Promise.all(
        records.map(async (rec) => {
          const sid = rec.sessionId;
          let status = rec.status;
          let stepCount = rec.stepCount ?? 0;
          let lastActivity = rec.lastActivity ?? "";
          if (rec.platform === "dsh") {
            const slot = dshPlatform?.getCachedProgress?.(sid);
            if (slot) {
              lastActivity = slot.currentAction || lastActivity;
            }
          } else if (rec.platform === "agy" && rec.status === "running" && agyPlatform) {
            const live = await agyPlatform.inspectSession(sid, { includeLastReply: false }).catch(() => null);
            if (live?.exists) {
              stepCount = live.stepCount ?? stepCount;
              lastActivity = live.lastActivity || lastActivity;
            }
          }
          return {
            sessionId: sid,
            platform: rec.platform,
            model: rec.model,
            title: rec.title,
            status,
            stepCount,
            lastActivity,
            ...(rec.error ? { error: rec.error } : {}),
            ...(rec.startedAtMs ? { elapsedSec: Math.round((Date.now() - rec.startedAtMs) / 1000) } : {}),
          };
        }),
      );
      return {
        ok: true,
        action: "status",
        ...(resolved.batch?.batchId || batchId ? { batchId: resolved.batch?.batchId ?? batchId } : {}),
        members,
      };
    }

    if (action === "result") {
      const results = await Promise.all(
        records.map(async (rec) => {
          const sid = rec.sessionId;
          if (rec.platform === "agy") {
            const live = agyPlatform ? await agyPlatform.inspectSession(sid, { includeLastReply: true }).catch(() => null) : null;
            if (live?.exists && live.lastReplyFull !== undefined) {
              return {
                ok: true,
                sessionId: sid,
                platform: "agy",
                status: rec.status,
                text: live.lastReplyFull,
                truncated: Boolean(live.lastReplyTruncated),
              };
            }
            const cached = await readDirectResult(sid, { env });
            if (cached?.text) {
              return { ok: true, sessionId: sid, platform: "agy", status: rec.status, text: cached.text, truncated: Boolean(cached.truncated) };
            }
            return { ok: false, sessionId: sid, platform: "agy", code: "RESULT_NOT_CACHED", message: "该 AGY 会话尚未产生助手回复或未缓存" };
          }

          const mem = dshPlatform?.getLastReply?.(sid);
          if (mem?.text) {
            return { ok: true, sessionId: sid, platform: "dsh", status: rec.status, text: mem.text, truncated: Boolean(mem.truncated) };
          }
          const cached = await readDirectResult(sid, { env });
          if (cached?.text) {
            return { ok: true, sessionId: sid, platform: "dsh", status: rec.status, text: cached.text, truncated: Boolean(cached.truncated) };
          }
          return {
            ok: false,
            sessionId: sid,
            platform: "dsh",
            code: "RESULT_NOT_CACHED",
            message: "DSH 历史未缓存末轮全文，请在 DSH 客户端侧栏查看该会话",
          };
        }),
      );
      if (resolved.mode === "single") {
        if (results[0]?.ok === false) {
          return {
            ok: false,
            action: "result",
            ...results[0],
          };
        }
        return {
          ok: true,
          action: "result",
          ...results[0],
          results,
        };
      }
      return {
        ok: true,
        action: "result",
        ...(resolved.batch?.batchId || batchId ? { batchId: resolved.batch?.batchId ?? batchId } : {}),
        results,
      };
    }

    if (action === "cancel") {
      const cancelled = [];
      for (const rec of records) {
        const sid = rec.sessionId;
        if (rec.platform === "dsh") {
          await dshPlatform?.cancelSession?.(sid).catch(() => {});
          if (resolved.batch) {
            await settleMember(resolved.batch, rec, {
              status: "cancelled",
              lastActivity: "已请求取消",
              explicitCancelled: true,
            });
          } else {
            await upsertPanelSession({ sessionId: sid, status: "cancelled", lastActivity: "已请求取消", settledAt: new Date().toISOString() }, { env }).catch(() => {});
          }
          cancelled.push({ sessionId: sid, platform: "dsh", status: "cancelled", localCancelled: true });
        } else {
          stopAgyPoller(sid);
          if (resolved.batch) {
            await settleMember(resolved.batch, rec, {
              status: "cancelled",
              lastActivity: "已本地取消跟踪",
              explicitCancelled: true,
            });
          } else {
            await upsertPanelSession({ sessionId: sid, status: "cancelled", lastActivity: "已本地取消跟踪", settledAt: new Date().toISOString() }, { env }).catch(() => {});
            await markMemberConvSettled({ sessionId: sid, status: "cancelled", env }).catch(() => {});
          }
          cancelled.push({
            sessionId: sid,
            platform: "agy",
            status: "cancelled",
            localCancelled: true,
            hostStopRequired: true,
            message: "AGY 后端仍在运行的轮次无法由 CLI 强制中止，若需立即停机请点击侧栏停止按钮",
          });
        }
      }
      if (resolved.mode === "single") {
        return { ok: true, action: "cancel", ...cancelled[0] };
      }
      return { ok: true, action: "cancel", cancelled };
    }

    throw makeEngineError("USAGE", `未知 agent-status action：${action}`);
  }

  async function reconcileDirectInflightOnStartup() {
    const batches = await readDirectInflight({ env });
    const entries = Object.values(batches || {});
    if (entries.length === 0) return { reconciled: 0 };
    let reconciled = 0;

    for (const stored of entries) {
      if (!stored?.batchId || !Array.isArray(stored.items) || stored.items.length === 0) continue;
      reconciled += 1;
      const batch = {
        batchId: stored.batchId,
        projectRoot: stored.projectRoot || "",
        leadConversationId: stored.leadConversationId || null,
        startedAtMs: stored.startedAtMs || Date.now(),
        items: stored.items.map((raw) => ({
          ...raw,
          status: "running",
          sawRunning: false,
          stepCount: raw.baselineStepCount ?? 0,
          lastActivity: "重启恢复对账中",
          stalledWarned: false,
          error: null,
          lastReplyPreview: "",
          explicitCancelled: false,
          lastProgressAt: Date.now(),
        })),
        finalized: false,
      };
      activeBatches.set(batch.batchId, batch);

      for (const item of batch.items) {
        if (item.platform === "dsh") {
          await settleMember(batch, item, {
            status: "failed",
            error: "BRIDGE_RESTARTED_DSH_TURN_INTERRUPTED: MCP 服务重启导致 DSH 连接中断，可通过 agent-followup 原会话续接",
            lastActivity: "MCP 重启中断",
          });
          continue;
        }
        // AGY 成员按双条件核查或续挂轮询器
        const live = agyPlatform ? await agyPlatform.inspectSession(item.sessionId, { includeLastReply: true }).catch(() => null) : null;
        if (live?.exists && live.runState === "RUN_STATE_IDLE" && Number(live.assistantCount || 0) > (item.baselineAssistantCount ?? 0)) {
          await settleMember(batch, item, {
            status: "done",
            lastText: live.lastReplyFull || live.lastReplyPreview || "",
            lastReplyPreview: live.lastReplyPreview || "",
            lastTextTruncated: Boolean(live.lastReplyTruncated),
            stepCount: live.stepCount,
            lastActivity: live.lastActivity || "已完成",
          });
        } else {
          startAgyPoller(batch, item);
        }
      }
      await finalizeBatchIfComplete(batch);
    }

    ensureWatchdogStarted();
    return { reconciled };
  }

  /**
   * 挂载方向 B（tw-dispatch / 重启恢复）所需的 AGY 双条件轮询器，并同步面板、防递归表与进展缓存。
   */
  function attachAgyWatcher({
    sessionId,
    baselineAssistantCount = 0,
    baselineStepCount = 0,
    leadConversationId = null,
    mode = "twr",
    model = "",
    title = "",
    meta = {},
    onProgress,
    onSettled,
  } = {}) {
    if (!sessionId || !agyPlatform) return;
    let settled = false;
    const startedAtMs = Date.now();
    updateMemberProgressCache(sessionId, {
      turnActive: true,
      startedAtMs,
      lastProgressAt: startedAtMs,
      stepCount: baselineStepCount,
      currentAction: meta?.initialAction || "已启动",
    });

    startAgyPollingLoop({
      sessionId,
      baselineStepCount,
      baselineAssistantCount,
      turnStartedAt: startedAtMs,
      initialStepCount: baselineStepCount,
      isActive: () => !settled,
      onSample: async ({ res, stepCount, lastProgressAt, lastActivity }) => {
        const activeText = lastActivity || (res.running ? "运行中" : "排队中");
        updateMemberProgressCache(sessionId, {
          turnActive: true,
          stepCount,
          lastProgressAt,
          currentAction: activeText,
        });
        onProgress?.({
          sessionId,
          slot: {
            turnActive: true,
            stepCount,
            idleMs: Math.max(0, Date.now() - lastProgressAt),
            currentAction: activeText,
          },
        });
        await upsertPanelSession(
          {
            sessionId,
            ...(leadConversationId ? { leadConversationId } : {}),
            mode,
            platform: "agy",
            ...(meta.task ? { task: meta.task } : {}),
            ...(meta.waveId ? { waveId: meta.waveId } : {}),
            ...(meta.role ? { role: meta.role } : {}),
            ...(meta.package !== undefined ? { package: meta.package } : {}),
            ...(meta.key ? { key: meta.key } : {}),
            ...(model ? { model } : {}),
            ...(title ? { title } : {}),
            status: "running",
            stepCount,
            lastActivity: activeText,
          },
          { env },
        ).catch(() => {});
      },
      onSettle: async (outcome) => {
        if (settled) return;
        settled = true;
        const failed = outcome.status !== "done";
        const status = outcome.status || "done";
        const settledAt = new Date().toISOString();
        const preview = outcome.lastReplyPreview || (outcome.lastText ? sanitizePreview(outcome.lastText) : "");
        const lastActivity = outcome.lastActivity || (failed ? "失败" : "已完成");
        updateMemberProgressCache(sessionId, {
          turnActive: false,
          stepCount: outcome.stepCount ?? baselineStepCount,
          lastProgressAt: Date.now(),
          currentAction: lastActivity,
        });
        await markMemberConvSettled({ sessionId, status, env }).catch(() => {});
        await upsertPanelSession(
          {
            sessionId,
            ...(leadConversationId ? { leadConversationId } : {}),
            mode,
            platform: "agy",
            ...(meta.task ? { task: meta.task } : {}),
            ...(meta.waveId ? { waveId: meta.waveId } : {}),
            ...(meta.role ? { role: meta.role } : {}),
            ...(meta.package !== undefined ? { package: meta.package } : {}),
            ...(meta.key ? { key: meta.key } : {}),
            ...(model ? { model } : {}),
            ...(title ? { title } : {}),
            status,
            stepCount: outcome.stepCount ?? baselineStepCount,
            lastActivity,
            ...(preview ? { lastReplyPreview: preview } : {}),
            ...(outcome.error ? { error: outcome.error } : {}),
            settledAt,
          },
          { env },
        ).catch(() => {});
        await onSettled?.({
          stopReason: failed ? "error" : "end_turn",
          ...(outcome.error ? { error: outcome.error } : {}),
          ...(outcome.lastText ? { lastText: outcome.lastText } : {}),
          ...(outcome.lastTextTruncated ? { lastTextTruncated: true } : {}),
          stepCount: outcome.stepCount,
          lastActivity,
        });
      },
    });
  }

  /**
   * 方向 B 公共跨平台成员调度原语（供 tw-dispatch 共用）：统一写入面板投影与防串台锁，AGY 挂载双条件对账。
   */
  async function dispatchMemberTurn({
    platform = "dsh",
    mode = "new",
    cwd,
    sessionId,
    modelRef,
    title,
    prompt,
    leadConversationId = null,
    meta = {},
    onSessionBound,
    onProgress,
    onSettled,
  } = {}) {
    const modelLabel = formatModelLabel(modelRef);
    const panelMode = meta?.mode || "twr";

    if (platform === "agy") {
      if (!agyPlatform) throw makeEngineError("SIDECAR_UNAVAILABLE", "未注册 AGY 执行平台");
      if (modelRef?.effort !== undefined && String(modelRef.effort).trim() !== "") {
        throw makeEngineError("AGY_EFFORT_UNSUPPORTED", "AGY 平台不支持独立 effort 参数，请改用带强度后缀的 AGY model-id");
      }
      if (mode === "new") {
        if (!leadConversationId) {
          throw makeEngineError("LEAD_CONV_UNBOUND", "TWR 派发 AGY 成员需要有效主对话 leadConversationId 绑定");
        }
        let boundId = null;
        const launched = await agyPlatform.launchOrResume({
          mode: "new",
          leadConversationId,
          modelRef,
          title,
          prompt,
          tags: ["twr-member"],
          onSessionBound: async (sid) => {
            boundId = sid;
            await bindSessionOwner({
              sessionId: sid,
              leadConversationId,
              platform: "agy",
              mode: panelMode,
              projectRoot: cwd || null,
              env,
            });
            await markMemberConvRunning({
              sessionId: sid,
              leadConversationId,
              platform: "agy",
              mode: panelMode,
              env,
            });
            await upsertPanelSession(
              {
                sessionId: sid,
                leadConversationId,
                mode: panelMode,
                platform: "agy",
                task: meta.task ?? null,
                waveId: meta.waveId ?? null,
                role: meta.role ?? null,
                package: meta.package ?? null,
                key: meta.key ?? null,
                model: modelLabel,
                effort: null,
                title,
                status: "running",
                stepCount: 0,
                lastActivity: "已启动",
                startedAt: new Date().toISOString(),
                settledAt: null,
              },
              { env },
            );
            await onSessionBound?.(sid, {
              baselineAssistantCount: 0,
              baselineStepCount: 0,
              sendState: "sent",
            });
          },
        });
        const sid = boundId || launched.sessionId;
        attachAgyWatcher({
          sessionId: sid,
          baselineAssistantCount: 0,
          baselineStepCount: 0,
          leadConversationId,
          mode: panelMode,
          model: modelLabel,
          title,
          meta,
          onProgress,
          onSettled,
        });
        return {
          sessionId: sid,
          started: true,
          baselineAssistantCount: 0,
          baselineStepCount: 0,
          sendState: "sent",
        };
      }

      // AGY 续派：先检查存在性与空闲状态，读取基线并在发包结果未知时仍挂载对账轮询
      if (!sessionId) throw makeEngineError("INVALID_PARAMS", "AGY 续派缺少 sessionId");
      const inspected = await agyPlatform.inspectSession(sessionId, { includeLastReply: false });
      if (!inspected?.exists) {
        throw makeEngineError("AGY_SESSION_MISSING", `续派 AGY 会话 ${sessionId} 已不存在，禁止静默新建`);
      }
      if (inspected.running || inspected.runState === "RUN_STATE_RUNNING") {
        throw makeEngineError("AGY_SESSION_RUNNING", `续派 AGY 会话 ${sessionId} 仍在运行中，拒绝并发续投正文`);
      }
      const baselineStepCount = Number(inspected.stepCount || 0);
      const baselineAssistantCount = Number(inspected.assistantCount || 0);

      await bindSessionOwner({
        sessionId,
        leadConversationId: leadConversationId || null,
        platform: "agy",
        mode: panelMode,
        projectRoot: cwd || null,
        env,
      }).catch((err) => {
        if (err?.code === "SESSION_OWNERSHIP_MISMATCH") throw err;
      });
      await markMemberConvRunning({
        sessionId,
        leadConversationId: leadConversationId || null,
        platform: "agy",
        mode: panelMode,
        env,
      });

      try {
        await agyPlatform.launchOrResume({
          mode: "followup",
          leadConversationId,
          sessionId,
          prompt,
          onSessionBound: async (sid) => {
            await upsertPanelSession(
              {
                sessionId: sid,
                ...(leadConversationId ? { leadConversationId } : {}),
                mode: panelMode,
                platform: "agy",
                ...(meta.task ? { task: meta.task } : {}),
                ...(meta.waveId ? { waveId: meta.waveId } : {}),
                ...(meta.role ? { role: meta.role } : {}),
                ...(meta.package !== undefined ? { package: meta.package } : {}),
                ...(meta.key ? { key: meta.key } : {}),
                ...(modelLabel ? { model: modelLabel } : {}),
                ...(title ? { title } : {}),
                status: "running",
                stepCount: baselineStepCount,
                lastActivity: "续派发送中",
                settledAt: null,
              },
              { env },
            );
          },
        });
      } catch (err) {
        if (err?.code === "AGY_SEND_UNKNOWN") {
          await upsertPanelSession(
            {
              sessionId,
              ...(leadConversationId ? { leadConversationId } : {}),
              mode: panelMode,
              platform: "agy",
              ...(meta.task ? { task: meta.task } : {}),
              ...(meta.waveId ? { waveId: meta.waveId } : {}),
              ...(meta.role ? { role: meta.role } : {}),
              ...(meta.package !== undefined ? { package: meta.package } : {}),
              ...(meta.key ? { key: meta.key } : {}),
              status: "running",
              lastActivity: "发送结果未知，正在对账",
            },
            { env },
          ).catch(() => {});
          await onSessionBound?.(sessionId, {
            baselineAssistantCount,
            baselineStepCount,
            sendState: "AGY_SEND_UNKNOWN",
          }).catch(() => {});
          attachAgyWatcher({
            sessionId,
            baselineAssistantCount,
            baselineStepCount,
            leadConversationId,
            mode: panelMode,
            model: modelLabel,
            title,
            meta: { ...meta, initialAction: "发送结果未知，正在对账" },
            onProgress,
            onSettled,
          });
          err.sessionId = sessionId;
          err.baselineAssistantCount = baselineAssistantCount;
          err.baselineStepCount = baselineStepCount;
        }
        throw err;
      }

      await onSessionBound?.(sessionId, {
        baselineAssistantCount,
        baselineStepCount,
        sendState: "sent",
      });
      attachAgyWatcher({
        sessionId,
        baselineAssistantCount,
        baselineStepCount,
        leadConversationId,
        mode: panelMode,
        model: modelLabel,
        title,
        meta: { ...meta, initialAction: "续派中" },
        onProgress,
        onSettled,
      });
      return {
        sessionId,
        started: true,
        baselineAssistantCount,
        baselineStepCount,
        sendState: "sent",
      };
    }

    // DSH 分支
    if (!dshPlatform) throw makeEngineError("DSH_OFFLINE", "未注册 DSH 执行平台");
    let boundSid = sessionId || null;
    const startedAtIso = new Date().toISOString();
    const launched = await dshPlatform.launchOrResume({
      mode,
      cwd,
      sessionId,
      modelRef,
      title,
      prompt,
      onSessionBound: async (sid) => {
        boundSid = sid;
        await bindSessionOwner({
          sessionId: sid,
          leadConversationId: leadConversationId || null,
          platform: "dsh",
          mode: panelMode,
          projectRoot: cwd || null,
          env,
        }).catch((err) => {
          if (err?.code === "SESSION_OWNERSHIP_MISMATCH") throw err;
        });
        await upsertPanelSession(
          {
            sessionId: sid,
            ...(leadConversationId ? { leadConversationId } : {}),
            mode: panelMode,
            platform: "dsh",
            ...(meta.task ? { task: meta.task } : {}),
            ...(meta.waveId ? { waveId: meta.waveId } : {}),
            ...(meta.role ? { role: meta.role } : {}),
            ...(meta.package !== undefined ? { package: meta.package } : {}),
            ...(meta.key ? { key: meta.key } : {}),
            ...(modelLabel ? { model: modelLabel } : {}),
            effort: modelRef?.effort ?? null,
            ...(title ? { title } : {}),
            status: "running",
            lastActivity: mode === "new" ? "已启动" : "续派中",
            ...(mode === "new" ? { startedAt: startedAtIso } : {}),
            settledAt: null,
          },
          { env },
        );
        await onSessionBound?.(sid, {
          baselineAssistantCount: 0,
          baselineStepCount: 0,
          sendState: "sent",
        });
        void appendMemberStreamEvent({
          sessionId: sid,
          event: { kind: "prompt", text: prompt, ts: Date.now() },
          env,
        }).catch(() => {});
      },
      onProgress: (progEvt) => {
        if (boundSid) {
          const act = progEvt?.slot?.currentAction;
          updateMemberProgressCache(boundSid, {
            turnActive: true,
            lastProgressAt: Date.now(),
            ...(act ? { currentAction: act } : {}),
          });
          if (act) {
            void upsertPanelSession({ sessionId: boundSid, lastActivity: act }, { env }).catch(() => {});
          }
          if (progEvt?.event) {
            void appendMemberStreamEvent({ sessionId: boundSid, event: progEvt.event, env }).catch(() => {});
          }
        }
        onProgress?.(progEvt);
      },
      onSettled: async (outcome) => {
        const sid = boundSid || sessionId || null;
        const failed = outcome?.stopReason === "error";
        const preview = outcome?.lastText ? sanitizePreview(outcome.lastText) : "";
        if (sid) {
          void appendMemberStreamEvent({
            sessionId: sid,
            event: {
              kind: "status",
              status: failed ? "failed" : "done",
              ...(failed && outcome?.error ? { error: outcome.error } : {}),
              ts: Date.now(),
            },
            env,
          }).catch(() => {});
          updateMemberProgressCache(sid, {
            turnActive: false,
            lastProgressAt: Date.now(),
            currentAction: failed ? "失败" : "已完成",
          });
          await upsertPanelSession(
            {
              sessionId: sid,
              ...(leadConversationId ? { leadConversationId } : {}),
              mode: panelMode,
              platform: "dsh",
              ...(meta.task ? { task: meta.task } : {}),
              ...(meta.waveId ? { waveId: meta.waveId } : {}),
              ...(meta.role ? { role: meta.role } : {}),
              ...(meta.package !== undefined ? { package: meta.package } : {}),
              ...(meta.key ? { key: meta.key } : {}),
              status: failed ? "failed" : "done",
              lastActivity: failed ? "失败" : "已完成",
              ...(preview ? { lastReplyPreview: preview } : {}),
              ...(outcome?.error ? { error: outcome.error } : {}),
              settledAt: new Date().toISOString(),
            },
            { env },
          ).catch(() => {});
        }
        await onSettled?.(outcome);
      },
    });
    return launched;
  }

  async function inspectMemberSession({ platform = "dsh", sessionId, includeLastReply = false } = {}) {
    if (platform === "agy") {
      if (!agyPlatform) throw makeEngineError("SIDECAR_UNAVAILABLE", "未注册 AGY 执行平台");
      return agyPlatform.inspectSession(sessionId, { includeLastReply });
    }
    if (!dshPlatform) throw makeEngineError("DSH_OFFLINE", "未注册 DSH 执行平台");
    return dshPlatform.inspectSession(sessionId);
  }

  function getMemberProgress({ platform = "dsh", sessionId } = {}) {
    if (!sessionId) return null;
    if (platform === "dsh") {
      const slot = dshPlatform?.getCachedProgress?.(sessionId);
      if (slot) return slot;
    }
    const cached = memberProgressCache.get(sessionId);
    if (!cached) return null;
    const now = Date.now();
    return {
      turnActive: cached.turnActive,
      elapsedSec: Math.max(0, Math.round((now - cached.startedAtMs) / 1000)),
      idleMs: Math.max(0, now - cached.lastProgressAt),
      idleSec: Math.max(0, Math.round((now - cached.lastProgressAt) / 1000)),
      stepCount: cached.stepCount,
      currentAction: cached.currentAction,
      recentActions: cached.recentActions,
    };
  }

  function close() {
    closing = true;
    for (const sid of [...agyPollers.keys()]) {
      stopAgyPoller(sid);
    }
    activeBatches.clear();
    memberProgressCache.clear();
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  return {
    listModels,
    spawnBatch,
    followupSession,
    queryStatus,
    reconcileDirectInflightOnStartup,
    dispatchMemberTurn,
    attachAgyWatcher,
    inspectMemberSession,
    getMemberProgress,
    close,
    _activeBatches: activeBatches,
  };
}
