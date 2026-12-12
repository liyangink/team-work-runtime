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
  logger,
  inflightIndexPath,
  convMapPath,
  env = process.env,
  notifier,
  watchdogIntervalMs = 60_000,
  stallThresholdMs,
  defaultPlatform = "dsh",
} = {}) {
  const parsedStall = stallThresholdMs !== undefined ? Number(stallThresholdMs) : Number(env?.TWR_STALL_MS);
  const effectiveStallMs = Number.isFinite(parsedStall) && parsedStall > 0 ? parsedStall : 10 * 60 * 1000;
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
    for (const wave of activeWaves.values()) {
      if (wave.dispatching) continue;
      let runner = null;
      try {
        runner = registry?.get?.(wave.platform ?? defaultPlatform);
      } catch {}
      for (const key of wave.expectedKeys) {
        if (wave.settled.has(key) || wave.stalledWarned.has(key)) continue;
        const item = wave.items.get(key);
        if (!item) continue;
        const slot = item.sessionId ? runner?.getCachedProgress?.(item.sessionId) : null;
        const idleMs = typeof slot?.idleMs === "number"
          ? slot.idleMs
          : typeof slot?.idleSec === "number"
            ? slot.idleSec * 1000
            : Math.max(0, now - (item.startedAt ?? wave.startedAt));
        if (idleMs < effectiveStallMs) continue;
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
    const record = await registry.resolveConfigRecord(platformId);
    return registry.toRuntimeConfigSnapshot(record);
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
    const runner = registry.get(platform);
    await runner.preflight(normalizedRoot);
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
        const status = await runner.inspectSession(sid);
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
          const idxEntry = savedIndex.find((r) => path.resolve(String(r.projectRoot || "")) === normalizedRoot && r.task === task && r.key === item.key && r.sessionId === sid);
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
      try {
        const res = await withOwnerLock(dispatchLockPath(normalizedRoot, task, dispatchKey), async () => {
          const rec = await withTerminalConfig(snapshot, () =>
            readTerminalDispatchRecord(normalizedRoot, task, dispatchKey),
          );
          if (rec.writerSafety?.required) {
            throw new Error(rec.writerSafety.recovery ?? "存在重叠旧写者未停写，拒绝派发");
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
            const inspected = await runner.inspectSession(rec.expectedAgentId);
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

          const title = buildDispatchLabel({ task, stage: rec.stage }, rec, note);
          waveTracker.expectedKeys.add(dispatchKey);

          const launched = await runner.launchOrResume({
            mode: launchMode,
            cwd: normalizedRoot,
            sessionId: resumeSessionId,
            modelRef: rec.modelRef,
            title,
            prompt: rec.delivery,
            onSessionBound: async (boundSessionId) => {
              waveTracker.items.set(dispatchKey, {
                role: rec.role,
                package: rec.package,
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
              await updateInflightIndex(indexFile, (rows) => [
                ...rows.filter((r) => !(r.projectRoot === normalizedRoot && r.task === task && r.key === dispatchKey)),
                {
                  projectRoot: normalizedRoot,
                  task,
                  waveId,
                  key: dispatchKey,
                  sessionId: boundSessionId,
                  socketPath: runner.socketPath ?? null,
                  ...(resolvedConversationId ? { conversationId: resolvedConversationId } : {}),
                  priorUserMessageCount,
                  startedAt: Date.now(),
                },
              ]);
            },
            onSettled: async (outcome) => {
              if (closing) return;
              let reported = false;
              try {
                const check = await withTerminalConfig(snapshot, () => listTerminalInflight(normalizedRoot, task));
                reported = Array.isArray(check.reportedKeys) && check.reportedKeys.includes(dispatchKey);
              } catch {}
              recordSettledMember(runId, dispatchKey, { ...outcome, reported });
            },
          });

          logger?.info?.("member-dispatched", {
            task,
            waveId,
            key: dispatchKey,
            sessionId: launched.sessionId,
            detail: { role: rec.role, package: rec.package, platform },
          });
          return {
            ok: true,
            key: dispatchKey,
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
        waveTracker.expectedKeys.delete(dispatchKey);
        logger?.info?.("member-dispatch-failed", {
          task,
          waveId,
          key: dispatchKey,
          detail: String(error?.message ?? error),
        });
        dispatched.push({
          ok: false,
          key: dispatchKey,
          role: wave.role,
          package: wave.package ?? null,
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
    const runner = registry.get(platform);
    const inflight = await withTerminalConfig(undefined, () => listTerminalInflight(normalizedRoot, task));
    const statusCard = await withTerminalConfig(undefined, () =>
      executeParsedCommand(parseCommand(["status", "--task", task], { allowGlobal: false }), { projectRoot: normalizedRoot }),
    );

    const members = [];
    for (const item of inflight.items ?? []) {
      const sid = item.mappedAgentId ?? item.expectedAgentId ?? null;
      const slot = sid ? runner.getCachedProgress?.(sid) : null;
      let hostStatus = null;
      if ((!slot || !slot.turnActive) && sid) {
        try { hostStatus = await runner.inspectSession(sid); } catch {}
      }
      members.push({
        key: item.key,
        role: item.role,
        package: item.package ?? null,
        title: buildDispatchLabel({ task, stage: inflight.stage }, item),
        sessionId: sid,
        reported: false,
        runtimeState: slot?.turnActive
          ? "running"
          : hostStatus?.running
            ? "running"
            : hostStatus?.state ?? "unknown",
        elapsedSec: slot?.elapsedSec ?? null,
        idleSec: slot?.idleSec ?? (hostStatus?.lastEventAt ? Math.max(0, Math.round((Date.now() - hostStatus.lastEventAt) / 1000)) : null),
        currentAction: slot?.currentAction ?? (hostStatus?.lastToolName ? `${hostStatus.lastToolName}` : null),
        recentActions: slot?.recentActions ?? [],
        ...(slot?.contextTokens !== undefined ? { contextTokens: slot.contextTokens } : {}),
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
          if (convId) {
            interruptedWaves++;
            logger?.info?.("mcp-restarted-interrupted", {
              task: group.task,
              waveId: group.waveId,
              detail: { keys: stillInflight.map((r) => r.key) },
            });
            await notifier?.notify?.({
              event: "mcp-restarted-interrupted",
              task: group.task,
              projectRoot: normalizedRoot,
              waveId: group.waveId,
              conversationId: convId,
              keys: stillInflight.map((r) => ({ key: r.key, sessionId: r.sessionId })),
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
