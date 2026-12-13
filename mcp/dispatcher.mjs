import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  executeParsedCommand,
  readTerminalDispatchRecord,
  listTerminalInflight,
} from "../runtime-v3/cli.mjs";
import { withTerminalConfig } from "../runtime-v3/domain/caller-context.mjs";
import { renderFailure } from "../runtime-v3/help/errors.mjs";
import { isStrictReadOnlyHelpArgs, parseCommand } from "../runtime-v3/help/parse.mjs";
import { project } from "../runtime-v3/shell/public-view.mjs";
import { dispatchLockPath, withOwnerLock } from "../runtime-v3/store.mjs";
import { readConversationId } from "./conv-map.mjs";
import { buildDispatchLabel } from "./label.mjs";

const NEEDS_CONFIG_COMMANDS = new Set(["open", "plan", "decide", "models", "roles"]);
const indexLocks = new Map();

function normalizeInflightIndexPath(customPath) {
  return customPath || path.join(os.homedir(), ".team-work", "mcp-inflight.json");
}

function updateInflightIndex(indexPath, updater) {
  const prev = indexLocks.get(indexPath) ?? Promise.resolve();
  const nextJob = prev
    .catch(() => {})
    .then(async () => {
      await fsp.mkdir(path.dirname(indexPath), { recursive: true, mode: 0o700 });
      let list = [];
      try {
        const raw = await fsp.readFile(indexPath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
      const next = updater(list);
      const tmpPath = `${indexPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      try {
        await fsp.writeFile(tmpPath, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
        await fsp.rename(tmpPath, indexPath);
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => {});
        throw err;
      }
    });
  indexLocks.set(indexPath, nextJob);
  return nextJob.finally(() => {
    if (indexLocks.get(indexPath) === nextJob) {
      indexLocks.delete(indexPath);
    }
  });
}

/**
 * 构建 TWR MCP 调度器：负责 `tw`、`tw-dispatch`、`tw-progress` 全部编排与恢复对账。
 */
export function createDispatcher({
  registry,
  executionEngine = null,
  readDispatchRecordFn = readTerminalDispatchRecord,
  logger,
  inflightIndexPath,
  convMapPath,
  env = process.env,
  notifier,
  watchdogIntervalMs = 60_000,
  stallThresholdMs,
  getStallMs = null,
  defaultPlatform = "dsh",
} = {}) {
  const parsedStall = stallThresholdMs !== undefined ? Number(stallThresholdMs) : Number(env?.TWR_STALL_MS);
  const fallbackStallMs = Number.isFinite(parsedStall) && parsedStall > 0 ? parsedStall : 10 * 60 * 1000;
  function resolveEffectiveStallMs() {
    if (typeof getStallMs === "function") {
      const val = Number(getStallMs());
      if (Number.isFinite(val) && val >= 10_000) return val;
    }
    return fallbackStallMs;
  }
  const indexFile = normalizeInflightIndexPath(inflightIndexPath);
  // 按每次派单独立 runId 跟踪仅本次实际已进入 started 的 key（局部失败/重派同 waveId 绝不覆盖）
  const activeWaves = new Map();
  let watchdogTimer = null;
  let closing = false;

  function stopWatchdogIfIdle() {
    if (activeWaves.size === 0 && watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  function runWatchdogTick() {
    if (activeWaves.size === 0) {
      stopWatchdogIfIdle();
      return;
    }
    const now = Date.now();
    const stallMs = resolveEffectiveStallMs();
    for (const wave of activeWaves.values()) {
      if (wave.dispatching) continue;
      for (const key of wave.expectedKeys) {
        if (wave.settled.has(key) || wave.stalledWarned.has(key)) continue;
        const item = wave.items.get(key);
        if (!item) continue;
        const itemPlatform = item.platform ?? wave.platform ?? defaultPlatform;
        let runner = null;
        try {
          runner = registry?.get?.(itemPlatform);
        } catch {}
        const slot = item.sessionId
          ? (executionEngine?.getMemberProgress?.({ platform: itemPlatform, sessionId: item.sessionId })
            ?? runner?.getCachedProgress?.(item.sessionId))
          : null;
        const idleMs = typeof slot?.idleMs === "number"
          ? slot.idleMs
          : typeof slot?.idleSec === "number"
            ? slot.idleSec * 1000
            : Math.max(0, now - (item.startedAt ?? wave.startedAt));
        if (idleMs < stallMs) continue;
        wave.stalledWarned.add(key);
        const idleSec = Math.round(idleMs / 1000);
        logger?.info?.("wave-stall-warning", {
          task: wave.task,
          waveId: wave.waveId,
          key,
          sessionId: item.sessionId,
          detail: { idleSec, currentAction: slot?.currentAction ?? null },
        });
        void Promise.resolve(
          notifier?.notify?.({
            event: "wave-stall-warning",
            task: wave.task,
            projectRoot: wave.projectRoot,
            waveId: wave.waveId,
            ...(wave.conversationId ? { conversationId: wave.conversationId } : {}),
            key,
            role: item.role ?? "owner",
            package: item.package ?? null,
            sessionId: item.sessionId,
            idleSec,
            ...(slot?.currentAction ? { currentAction: slot.currentAction } : {}),
          }),
        ).catch(() => {});
      }
    }
  }

  function ensureWatchdogStarted() {
    if (watchdogTimer || watchdogIntervalMs <= 0 || activeWaves.size === 0) return;
    watchdogTimer = setInterval(runWatchdogTick, watchdogIntervalMs);
    watchdogTimer.unref?.();
  }

  function close() {
    closing = true;
    activeWaves.clear();
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
  }

  async function resolveRuntimeSnapshotForCommand(platformId) {
    const record = typeof registry?.resolveMergedConfigRecord === "function"
      ? await registry.resolveMergedConfigRecord()
      : await registry.resolveConfigRecord(platformId);
    return registry.toRuntimeConfigSnapshot(record);
  }

  function verifyFrozenPromptDigest(rec, dispatchKey) {
    if (typeof rec?.delivery !== "string" || !rec.delivery) {
      const err = new Error(`派发记录 ${dispatchKey} 缺少有效 delivery 正文`);
      err.code = "PROMPT_DIGEST_MISMATCH";
      throw err;
    }
    if (typeof rec?.promptDigest === "string" && rec.promptDigest.trim()) {
      const expectedHex = rec.promptDigest.trim().replace(/^sha256:/i, "").toLowerCase();
      const actualHex = crypto.createHash("sha256").update(rec.delivery, "utf8").digest("hex").toLowerCase();
      if (expectedHex !== actualHex) {
        const err = new Error(`派发记录 ${dispatchKey} 正文 sha256 与冻结 promptDigest 不一致（拒绝篡改投递）`);
        err.code = "PROMPT_DIGEST_MISMATCH";
        throw err;
      }
    }
  }

  /**
   * 工具 1：tw — 与 DSH 原生 tw-tool.js 保持同一权限边界（禁止非 help 的 dispatch-plan/dispatch-abort）。
   */
  async function runTw({ args, projectRoot, platform = "dsh" }) {
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
      return project(renderFailure({ command: "tw", code: "USAGE", message: "args 必须是字符串数组" }), { command: "tw", surface: "cli" });
    }
    if (typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) {
      return project(renderFailure({ command: "tw", code: "USAGE", message: "projectRoot 必须是绝对路径" }), { command: "tw", surface: "cli" });
    }
    const normalizedRoot = path.resolve(projectRoot);
    const parsed = parseCommand(args, { allowGlobal: false });
    if (!isStrictReadOnlyHelpArgs(args) && (parsed.command === "dispatch-plan" || parsed.command === "dispatch-abort")) {
      return project(
        renderFailure({
          command: parsed.command,
          code: "AUTH_ACTOR_INVALID",
          message: `MCP 工具 tw 禁止直接调用 ${parsed.command}（请使用 tw-dispatch 推进）`,
        }),
        { command: parsed.command, surface: "cli" },
      );
    }

    let snapshot;
    if (parsed.kind === "command" && NEEDS_CONFIG_COMMANDS.has(parsed.command)) {
      snapshot = await resolveRuntimeSnapshotForCommand(platform);
    }
    return withTerminalConfig(snapshot, () => executeParsedCommand(parsed, { projectRoot: normalizedRoot }));
  }

  function isWaveFullySettled(wave) {
    if (wave.expectedKeys.size === 0) return false;
    for (const k of wave.expectedKeys) {
      if (!wave.settled.has(k)) return false;
    }
    return true;
  }

  function recordSettledMember(runId, key, info) {
    if (closing) return;
    const wave = activeWaves.get(runId);
    if (!wave) return;
    wave.settled.set(key, info);
    // 仅当整波并发派发循环已经完成（!dispatching）才检查是否全部结算，防止前包早退抢先结算丢弃后续包
    if (!wave.dispatching && isWaveFullySettled(wave)) {
      activeWaves.delete(runId);
      stopWatchdogIfIdle();
      void emitWaveSettled(wave);
    }
  }

  async function emitWaveSettled(wave) {
    if (closing) return;
    try {
      const results = [];
      for (const key of wave.expectedKeys) {
        const outcome = wave.settled.get(key) ?? {};
        const item = wave.items.get(key) ?? {};
        results.push({
          key,
          role: item.role ?? "owner",
          package: item.package ?? null,
          sessionId: item.sessionId,
          reported: Boolean(outcome.reported),
          stopReason: outcome.stopReason ?? "end_turn",
          ...(outcome.error ? { error: outcome.error } : {}),
          ...(!outcome.reported && outcome.lastText ? { fallbackSummary: outcome.lastText } : {}),
        });
      }
      const statusCard = await withTerminalConfig(undefined, () =>
        executeParsedCommand(parseCommand(["status", "--task", wave.task], { allowGlobal: false }), {
          projectRoot: wave.projectRoot,
        }),
      );
      await updateInflightIndex(indexFile, (rows) =>
        rows.filter((r) => !(r.projectRoot === wave.projectRoot && r.task === wave.task && r.waveId === wave.waveId && wave.expectedKeys.has(r.key))),
      );
      const event = {
        event: "wave-settled",
        task: wave.task,
        projectRoot: wave.projectRoot,
        waveId: wave.waveId,
        ...(wave.conversationId ? { conversationId: wave.conversationId } : {}),
        results,
        nextStatus: {
          status: statusCard?.status ?? "unknown",
          ...(statusCard?.ready?.ref ? { readyRef: statusCard.ready.ref } : {}),
          pendingDecisionCount: Array.isArray(statusCard?.pendingDecisions) ? statusCard.pendingDecisions.length : 0,
        },
      };
      logger?.info?.("wave-settled", { task: wave.task, waveId: wave.waveId, detail: { count: results.length } });
      await notifier?.notify?.(event);
    } catch (error) {
      logger?.info?.("wave-settled-error", { task: wave.task, waveId: wave.waveId, detail: String(error?.message ?? error) });
    }
  }

  /**
   * 工具 2：tw-dispatch — 推进编排、并发按 key 加锁起会话、严格校验模型、精准对账与整波汇聚。
   */
  async function runDispatch({ task, projectRoot, ready, brief, note, platform = "dsh", conversationId }) {
    if (typeof task !== "string" || !task.trim() || typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) {
      return project(
        renderFailure({ command: "dispatch-plan", code: "USAGE", message: "task 与绝对路径 projectRoot 均必填" }),
        { command: "dispatch-plan", surface: "cli" },
      );
    }

    const normalizedRoot = path.resolve(projectRoot);
    const defaultRunner = registry.has?.(platform)
      ? registry.get(platform)
      : registry.has?.(defaultPlatform)
        ? registry.get(defaultPlatform)
        : null;
    if (defaultRunner?.preflight) {
      await defaultRunner.preflight(normalizedRoot);
    }
    // 校验并解析配置快照（含 DSH 优先合并与 DSH_CONFIG_CORRUPT/PROVIDER_NAME_CONFLICT 硬停）
    const snapshot = await resolveRuntimeSnapshotForCommand(platform);

    const args = ["dispatch-plan", "--task", task];
    if (typeof ready === "string" && ready.trim()) args.push("--ready", ready.trim());
    if (brief && typeof brief === "object" && Object.keys(brief).length > 0) {
      args.push("--brief", JSON.stringify(brief));
    }

    const planCard = await withTerminalConfig(snapshot, () =>
      executeParsedCommand(parseCommand(args, { allowGlobal: false }), { projectRoot: normalizedRoot }),
    );

    if (planCard?.ok === false && planCard?.stop !== "wait-inflight") {
      return planCard;
    }

    // 处理 wait-inflight 对账分支
    if (planCard?.stop === "wait-inflight") {
      const inflight = await withTerminalConfig(snapshot, () => listTerminalInflight(normalizedRoot, task));
      let savedIndex = [];
      try {
        const raw = fs.readFileSync(indexFile, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) savedIndex = parsed;
      } catch {}

      const audits = [];
      let needsRecover = false;
      for (const item of inflight.items ?? []) {
        const sid = item.mappedAgentId ?? item.expectedAgentId;
        if (!sid) {
          audits.push({ key: item.key, action: "unmapped", ok: false });
          needsRecover = true;
          continue;
        }
        const idxEntry = savedIndex.find(
          (r) => path.resolve(String(r.projectRoot || "")) === normalizedRoot && r.task === task && r.key === item.key && r.sessionId === sid,
        );
        const itemPlatform = idxEntry?.platform || "dsh";
        if (itemPlatform === "agy") {
          const agyStatus = executionEngine
            ? await executionEngine.inspectMemberSession({ platform: "agy", sessionId: sid }).catch(() => null)
            : null;
          if (idxEntry?.sendState === "AGY_SEND_UNKNOWN") {
            if (agyStatus?.exists && (agyStatus.running || agyStatus.runState === "RUN_STATE_RUNNING")) {
              audits.push({ key: item.key, sessionId: sid, platform: "agy", action: "wait", sendState: "AGY_SEND_UNKNOWN", ok: true, receiptVerified: false });
            } else {
              audits.push({
                key: item.key,
                sessionId: sid,
                platform: "agy",
                action: "agy-send-unknown-recover",
                sendState: "AGY_SEND_UNKNOWN",
                ok: false,
                recovery: "AGY 续派发送结果未知且会话未处于运行中，请先用 tw-progress / agent-status 核实后决定是否 recover",
              });
              needsRecover = true;
            }
          } else if (agyStatus?.exists && (agyStatus.running || agyStatus.runState === "RUN_STATE_RUNNING")) {
            audits.push({ key: item.key, sessionId: sid, platform: "agy", action: "wait", ok: true, receiptVerified: true });
          } else if (!agyStatus?.exists) {
            audits.push({ key: item.key, sessionId: sid, platform: "agy", action: "not-found", ok: false });
            needsRecover = true;
          } else {
            audits.push({
              key: item.key,
              sessionId: sid,
              platform: "agy",
              action: "persisted-stopped",
              ok: false,
              recovery: "AGY 成员会话已停在 IDLE 但未交卷，请核实成员是否已完成或通过 tw retire/重派恢复",
            });
            needsRecover = true;
          }
          continue;
        }
        const status = await registry.get("dsh").inspectSession(sid);
        if (status.ownership === "active-in-host-ui") {
          audits.push({
            key: item.key,
            sessionId: sid,
            action: "active-in-host-ui",
            ok: false,
            recovery: "检测到该会话正在 DSH UI 打开，禁止自动 resume；请先在 DSH UI 关闭该会话标签后决定 recover",
          });
          needsRecover = true;
        } else if (status.ownership === "owned-by-connection" && status.running) {
          audits.push({ key: item.key, sessionId: sid, action: "wait", ok: true, receiptVerified: true });
        } else if (status.ownership === "persisted-only") {
          const unprompted = idxEntry && typeof idxEntry.priorUserMessageCount === "number" && status.userMessageCount === idxEntry.priorUserMessageCount;
          audits.push({
            key: item.key,
            sessionId: sid,
            action: unprompted ? "prompt-missing-recover" : "persisted-stopped",
            ok: false,
            recovery: unprompted
              ? "会话已完成 agent-map 但未收到本轮正文即断连，请执行 recover 核实重投"
              : "会话已在磁盘落盘停稳且未交卷，请执行 recover 核实续跑或手工检查",
          });
          needsRecover = true;
        } else {
          audits.push({ key: item.key, sessionId: sid, action: status.ownership, ok: false });
          needsRecover = true;
        }
      }
      return {
        ...planCard,
        nextAction: needsRecover ? "recover" : "wait-children",
        dispatched: audits,
      };
    }

    const waves = Array.isArray(planCard?.waves) ? planCard.waves : [];
    if (planCard?.stop !== null || waves.length === 0) {
      return planCard;
    }

    // 自动绑定当前对话 conversationId（Hook 写入的 agy-conv-map.json 优先，回退环境变量）
    const resolvedConversationId = conversationId
      || (await readConversationId({ projectRoot: normalizedRoot, task, mapPath: convMapPath, env }));

    // 仅实际进入 started 的成员加入整波汇聚集合（内部用唯一 runId 避免同 waveId 重派相互覆盖）
    const waveId = waves[0]?.waveId ?? `wv-${Date.now()}`;
    const runId = crypto.randomUUID();
    const waveTracker = {
      runId,
      waveId,
      task,
      projectRoot: normalizedRoot,
      platform,
      conversationId: resolvedConversationId,
      startedAt: Date.now(),
      dispatching: true,
      expectedKeys: new Set(),
      settled: new Map(),
      items: new Map(),
      stalledWarned: new Set(),
    };
    activeWaves.set(runId, waveTracker);

    const dispatched = [];
    let failures = 0;

    for (const wave of waves) {
      const dispatchKey = wave.dispatchKey ?? wave.key;
      let targetPlatform = "dsh";
      let slotModelRef = null;
      let slotRole = wave.role;
      let slotPackage = wave.package ?? null;
      let slotTitle = "";
      let slotResumeId;
      try {
        const res = await withOwnerLock(dispatchLockPath(normalizedRoot, task, dispatchKey), async () => {
          const rec = await withTerminalConfig(snapshot, () =>
            readDispatchRecordFn(normalizedRoot, task, dispatchKey),
          );
          if (rec.writerSafety?.required) {
            throw new Error(rec.writerSafety.recovery ?? "存在重叠旧写者未停写，拒绝派发");
          }

          slotRole = rec.role;
          slotPackage = rec.package ?? null;
          slotModelRef = rec.modelRef ?? null;
          targetPlatform = rec.modelRef?.provider === "agy" ? "agy" : "dsh";
          verifyFrozenPromptDigest(rec, dispatchKey);

          if (targetPlatform === "agy" && rec.modelRef?.effort !== undefined && String(rec.modelRef.effort).trim() !== "") {
            const err = new Error("AGY 平台不支持独立 effort 参数，请改用带强度后缀的 AGY model-id");
            err.code = "AGY_EFFORT_UNSUPPORTED";
            throw err;
          }

          const needsContinuation = Boolean(
            rec.continuation && !rec.rebuildsFreshSession && !rec.sessionReset && !rec.expectedAgentIdReleased,
          );
          let launchMode = "new";
          let resumeSessionId;
          let priorUserMessageCount = 0;

          if (needsContinuation) {
            if (rec.expectedAgentIdMissing || !rec.expectedAgentId) {
              throw new Error("续派原会话 ID 未知或未经确认，拒绝静默新建会话；请先核对原映射与宿主状态");
            }
            if (rec.modelStaleForSession) {
              throw new Error("续派会话模型与当前任务角色模型不同，请先完成换模型确认或显式重置会话");
            }
            if (targetPlatform === "agy") {
              if (!executionEngine) {
                throw new Error("未装配执行引擎 ExecutionEngine，无法向 AGY 会话发起续派");
              }
              const inspected = await executionEngine.inspectMemberSession({
                platform: "agy",
                sessionId: rec.expectedAgentId,
              });
              if (!inspected?.exists) {
                throw new Error(`续派目标 AGY 会话 ${rec.expectedAgentId} 已不存在，禁止静默降级新建；请人工核实或重置会话`);
              }
              if (inspected.running || inspected.runState === "RUN_STATE_RUNNING") {
                throw new Error(`历史 AGY 会话 ${rec.expectedAgentId} 仍在运行中，拒绝向运行中的会话并发续投正文`);
              }
              launchMode = "followup";
              resumeSessionId = rec.expectedAgentId;
              priorUserMessageCount = Number(inspected.assistantCount || 0);
            } else {
              const targetRunner = registry.get("dsh");
              const inspected = executionEngine
                ? await executionEngine.inspectMemberSession({ platform: "dsh", sessionId: rec.expectedAgentId })
                : await targetRunner.inspectSession(rec.expectedAgentId);
              if (inspected.ownership === "active-in-host-ui") {
                throw new Error(`历史会话 ${rec.expectedAgentId} 当前正在 DSH UI 打开（active-in-host-ui），请先关闭 DSH 该会话标签再 recover`);
              }
              if (inspected.ownership === "owned-by-connection") {
                if (inspected.running === true) {
                  throw new Error(`历史会话 ${rec.expectedAgentId} 仍在运行中，拒绝向运行中的会话并发续投正文`);
                }
                launchMode = "followup";
                resumeSessionId = rec.expectedAgentId;
                priorUserMessageCount = inspected.userMessageCount ?? 0;
              } else if (inspected.ownership === "persisted-only") {
                launchMode = "resume";
                resumeSessionId = rec.expectedAgentId;
                priorUserMessageCount = inspected.userMessageCount ?? 0;
              } else {
                throw new Error(`续派目标会话 ${rec.expectedAgentId} 在宿主状态为 ${inspected.ownership}，禁止静默降级新建；请人工核实或重置会话`);
              }
            }
          }

          slotResumeId = resumeSessionId;
          const title = buildDispatchLabel({ task, stage: rec.stage }, rec, note);
          slotTitle = title;
          waveTracker.expectedKeys.add(dispatchKey);

          const onSessionBound = async (boundSessionId, boundMeta = {}) => {
            waveTracker.items.set(dispatchKey, {
              role: rec.role,
              package: rec.package,
              platform: targetPlatform,
              sessionId: boundSessionId,
              startedAt: Date.now(),
            });
            const mapped = await withTerminalConfig(snapshot, () =>
              executeParsedCommand(
                parseCommand(["agent-map", "--task", task, "--key", dispatchKey, "--agent", boundSessionId], { allowGlobal: false }),
                { projectRoot: normalizedRoot },
              ),
            );
            if (mapped?.ok === false) {
              throw new Error(mapped?.message || `agent-map 登记失败：${dispatchKey}`);
            }
            const targetRunner = registry.has?.(targetPlatform) ? registry.get(targetPlatform) : null;
            await updateInflightIndex(indexFile, (rows) => [
              ...rows.filter((r) => !(r.projectRoot === normalizedRoot && r.task === task && r.key === dispatchKey)),
              {
                projectRoot: normalizedRoot,
                task,
                waveId,
                key: dispatchKey,
                role: rec.role,
                package: rec.package ?? null,
                title,
                platform: targetPlatform,
                sendState: boundMeta.sendState ?? "sent",
                baselineAssistantCount: Number(boundMeta.baselineAssistantCount ?? priorUserMessageCount ?? 0),
                baselineStepCount: Number(boundMeta.baselineStepCount ?? 0),
                sessionId: boundSessionId,
                socketPath: targetRunner?.socketPath ?? null,
                ...(resolvedConversationId ? { conversationId: resolvedConversationId } : {}),
                priorUserMessageCount,
                startedAt: Date.now(),
              },
            ]);
          };

          const onSettled = async (outcome) => {
            if (closing) return;
            let reported = false;
            try {
              const check = await withTerminalConfig(snapshot, () => listTerminalInflight(normalizedRoot, task));
              reported = Array.isArray(check.reportedKeys) && check.reportedKeys.includes(dispatchKey);
            } catch {}
            recordSettledMember(runId, dispatchKey, { ...outcome, reported });
          };

          const launched = executionEngine
            ? await executionEngine.dispatchMemberTurn({
                platform: targetPlatform,
                mode: launchMode,
                cwd: normalizedRoot,
                sessionId: resumeSessionId,
                modelRef: rec.modelRef,
                title,
                prompt: rec.delivery,
                leadConversationId: resolvedConversationId,
                meta: {
                  mode: "twr",
                  task,
                  waveId,
                  role: rec.role,
                  package: rec.package ?? null,
                  key: dispatchKey,
                },
                onSessionBound,
                onSettled,
              })
            : await registry.get(targetPlatform).launchOrResume({
                mode: launchMode,
                cwd: normalizedRoot,
                sessionId: resumeSessionId,
                modelRef: rec.modelRef,
                title,
                prompt: rec.delivery,
                onSessionBound,
                onSettled,
              });

          logger?.info?.("member-dispatched", {
            task,
            waveId,
            key: dispatchKey,
            sessionId: launched.sessionId,
            detail: { role: rec.role, package: rec.package, platform: targetPlatform },
          });
          return {
            ok: true,
            key: dispatchKey,
            platform: targetPlatform,
            role: rec.role,
            package: rec.package,
            title,
            sessionId: launched.sessionId,
            action: launchMode === "new" ? "created" : launchMode === "resume" ? "resumed" : "followup",
            receiptVerified: true,
          };
        });
        dispatched.push(res);
      } catch (error) {
        failures++;
        const isAgySendUnknown = error?.code === "AGY_SEND_UNKNOWN";
        if (!isAgySendUnknown) {
          waveTracker.expectedKeys.delete(dispatchKey);
        }
        logger?.info?.("member-dispatch-failed", {
          task,
          waveId,
          key: dispatchKey,
          detail: String(error?.message ?? error),
        });
        dispatched.push({
          ok: false,
          ...(error?.code ? { code: error.code } : {}),
          ...(isAgySendUnknown ? { sendState: "AGY_SEND_UNKNOWN", sessionId: error.sessionId ?? slotResumeId ?? null } : {}),
          key: dispatchKey,
          platform: targetPlatform,
          role: slotRole,
          package: slotPackage,
          ...(slotTitle ? { title: slotTitle } : {}),
          error: String(error?.message ?? error),
        });
      }
    }

    waveTracker.dispatching = false;
    if (waveTracker.expectedKeys.size === 0) {
      activeWaves.delete(runId);
      stopWatchdogIfIdle();
    } else if (isWaveFullySettled(waveTracker)) {
      activeWaves.delete(runId);
      stopWatchdogIfIdle();
      void emitWaveSettled(waveTracker);
    } else {
      ensureWatchdogStarted();
    }

    return {
      ...planCard,
      ok: failures === 0,
      failures,
      nextAction: failures > 0 ? "recover" : "wait-children",
      dispatched,
    };
  }

  /**
   * 工具 3：tw-progress — 仅在用户主动询问或排查时调用的只读实时进展摘要（不含长正文）。
   */
  async function runProgress({ task, projectRoot, platform = "dsh" }) {
    if (typeof task !== "string" || !task.trim() || typeof projectRoot !== "string" || !path.isAbsolute(projectRoot)) {
      return { ok: false, code: "USAGE", message: "task 与绝对路径 projectRoot 均必填" };
    }
    const normalizedRoot = path.resolve(projectRoot);
    const inflight = await withTerminalConfig(undefined, () => listTerminalInflight(normalizedRoot, task));
    const statusCard = await withTerminalConfig(undefined, () =>
      executeParsedCommand(parseCommand(["status", "--task", task], { allowGlobal: false }), { projectRoot: normalizedRoot }),
    );
    let savedIndex = [];
    try {
      const raw = fs.readFileSync(indexFile, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) savedIndex = parsed;
    } catch {}

    const members = [];
    for (const item of inflight.items ?? []) {
      const sid = item.mappedAgentId ?? item.expectedAgentId ?? null;
      const idxEntry = savedIndex.find(
        (r) => path.resolve(String(r.projectRoot || "")) === normalizedRoot && r.task === task && r.key === item.key && (!sid || r.sessionId === sid),
      );
      const itemPlatform = idxEntry?.platform || platform;
      const runner = registry?.has?.(itemPlatform) ? registry.get(itemPlatform) : null;
      const slot = sid
        ? (executionEngine?.getMemberProgress?.({ platform: itemPlatform, sessionId: sid })
          ?? runner?.getCachedProgress?.(sid))
        : null;
      let hostStatus = null;
      if ((!slot || !slot.turnActive) && sid) {
        try {
          hostStatus = executionEngine
            ? await executionEngine.inspectMemberSession({ platform: itemPlatform, sessionId: sid })
            : await runner?.inspectSession?.(sid);
        } catch {}
      }
      members.push({
        key: item.key,
        platform: itemPlatform,
        role: item.role,
        package: item.package ?? null,
        title: buildDispatchLabel({ task, stage: inflight.stage }, item),
        sessionId: sid,
        reported: false,
        runtimeState: slot?.turnActive
          ? "running"
          : hostStatus?.running
            ? "running"
            : hostStatus?.runState === "RUN_STATE_IDLE"
              ? "idle"
              : hostStatus?.state ?? "unknown",
        elapsedSec: slot?.elapsedSec ?? null,
        idleSec: slot?.idleSec ?? (hostStatus?.lastEventAt ? Math.max(0, Math.round((Date.now() - hostStatus.lastEventAt) / 1000)) : null),
        stepCount: slot?.stepCount ?? hostStatus?.stepCount ?? null,
        currentAction: slot?.currentAction ?? hostStatus?.lastActivity ?? (hostStatus?.lastToolName ? `${hostStatus.lastToolName}` : null),
        recentActions: slot?.recentActions ?? [],
        ...(slot?.contextTokens !== undefined ? { contextTokens: slot.contextTokens } : {}),
        ...(idxEntry?.sendState ? { sendState: idxEntry.sendState } : {}),
      });
    }

    return {
      ok: true,
      task,
      stage: inflight.stage,
      status: statusCard?.status ?? null,
      waveId: inflight.items?.[0]?.waveId ?? null,
      members,
    };
  }

  /**
   * 进程重启后核对 ~/.team-work/mcp-inflight.json 遗留在途记录：
   * - 清理已在权威目录交卷/结束的陈旧条目；
   * - 对因断开连接而被 quiesce 中止、且带 conversationId 的遗留在途波次补发一次中断提醒。
   */
  async function reconcileInterruptedOnStartup() {
    let rows = [];
    try {
      const raw = await fsp.readFile(indexFile, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) rows = parsed;
    } catch {
      return { checked: 0, interruptedWaves: 0, cleaned: 0 };
    }
    if (rows.length === 0) return { checked: 0, interruptedWaves: 0, cleaned: 0 };

    const groups = new Map();
    for (const row of rows) {
      if (!row || typeof row.projectRoot !== "string" || typeof row.task !== "string" || typeof row.key !== "string") continue;
      const gKey = `${row.projectRoot}\0${row.task}\0${row.waveId ?? ""}`;
      let g = groups.get(gKey);
      if (!g) {
        g = { projectRoot: row.projectRoot, task: row.task, waveId: row.waveId ?? null, rows: [] };
        groups.set(gKey, g);
      }
      g.rows.push(row);
    }

    const rowId = (r) => `${r.projectRoot}\0${r.task}\0${r.waveId ?? ""}\0${r.key}\0${r.sessionId ?? ""}`;
    const staleSet = new Set();
    let interruptedWaves = 0;

    for (const group of groups.values()) {
      const normalizedRoot = path.resolve(group.projectRoot);
      const taskDir = path.join(normalizedRoot, ".team-work", "tasks", group.task);
      if (!fs.existsSync(taskDir)) {
        for (const r of group.rows) staleSet.add(rowId(r));
        continue;
      }
      try {
        const inflight = await withTerminalConfig(undefined, () => listTerminalInflight(normalizedRoot, group.task));
        const openKeys = new Set((inflight.items ?? []).map((i) => i.key));
        const reportedKeys = new Set(inflight.reportedKeys ?? []);
        const stillInflight = [];
        for (const r of group.rows) {
          if (openKeys.has(r.key) && !reportedKeys.has(r.key)) {
            stillInflight.push(r);
          } else {
            staleSet.add(rowId(r));
          }
        }
        if (stillInflight.length > 0) {
          const convId = stillInflight.find((r) => typeof r.conversationId === "string" && r.conversationId.trim())?.conversationId
            ?? (await readConversationId({ projectRoot: normalizedRoot, task: group.task, mapPath: convMapPath, env }));
          const needInterruptNotice = [];
          for (const r of stillInflight) {
            if (r.platform === "agy" && executionEngine && r.sessionId) {
              const live = await executionEngine
                .inspectMemberSession({ platform: "agy", sessionId: r.sessionId, includeLastReply: false })
                .catch(() => null);
              if (live?.exists && (live.running || live.runState === "RUN_STATE_RUNNING" || Number(live.assistantCount || 0) > Number(r.baselineAssistantCount ?? 0) || r.sendState === "AGY_SEND_UNKNOWN")) {
                const runId = crypto.randomUUID();
                const resumeTracker = {
                  runId,
                  waveId: group.waveId ?? `wv-rec`,
                  task: group.task,
                  projectRoot: normalizedRoot,
                  platform: "agy",
                  conversationId: convId,
                  startedAt: r.startedAt ?? Date.now(),
                  dispatching: false,
                  expectedKeys: new Set([r.key]),
                  settled: new Map(),
                  items: new Map([[r.key, { role: r.role ?? "owner", package: r.package ?? null, platform: "agy", sessionId: r.sessionId, startedAt: r.startedAt ?? Date.now() }]]),
                  stalledWarned: new Set(),
                };
                activeWaves.set(runId, resumeTracker);
                executionEngine.attachAgyWatcher({
                  sessionId: r.sessionId,
                  baselineAssistantCount: Number(r.baselineAssistantCount ?? 0),
                  baselineStepCount: Number(r.baselineStepCount ?? 0),
                  leadConversationId: convId || null,
                  mode: "twr",
                  title: r.title || "",
                  meta: { task: group.task, waveId: group.waveId, role: r.role ?? "owner", package: r.package ?? null, key: r.key, initialAction: "重启恢复对账中" },
                  onSettled: async (outcome) => {
                    if (closing) return;
                    let reported = false;
                    try {
                      const check = await withTerminalConfig(undefined, () => listTerminalInflight(normalizedRoot, group.task));
                      reported = Array.isArray(check.reportedKeys) && check.reportedKeys.includes(r.key);
                    } catch {}
                    recordSettledMember(runId, r.key, { ...outcome, reported });
                  },
                });
                ensureWatchdogStarted();
                continue;
              }
            }
            needInterruptNotice.push(r);
          }

          if (needInterruptNotice.length > 0 && convId) {
            interruptedWaves++;
            logger?.info?.("mcp-restarted-interrupted", {
              task: group.task,
              waveId: group.waveId,
              detail: { keys: needInterruptNotice.map((r) => r.key) },
            });
            await notifier?.notify?.({
              event: "mcp-restarted-interrupted",
              task: group.task,
              projectRoot: normalizedRoot,
              waveId: group.waveId,
              conversationId: convId,
              keys: needInterruptNotice.map((r) => ({ key: r.key, sessionId: r.sessionId, platform: r.platform ?? "dsh" })),
            });
          }
        }
      } catch (err) {
        if (err?.code === "ENOENT" || err?.code === "TASK_NOT_FOUND") {
          for (const r of group.rows) staleSet.add(rowId(r));
          continue;
        }
        logger?.info?.("reconcile-startup-error", {
          task: group.task,
          waveId: group.waveId,
          detail: String(err?.message ?? err),
        });
      }
    }

    let cleaned = 0;
    if (staleSet.size > 0) {
      await updateInflightIndex(indexFile, (current) => {
        const kept = current.filter((r) => !staleSet.has(rowId(r)));
        cleaned = Math.max(0, current.length - kept.length);
        return kept;
      });
    }

    return { checked: rows.length, interruptedWaves, cleaned };
  }

  return {
    runTw,
    runDispatch,
    runProgress,
    reconcileInterruptedOnStartup,
    close,
    get activeWaveCount() {
      return activeWaves.size;
    },
  };
}
