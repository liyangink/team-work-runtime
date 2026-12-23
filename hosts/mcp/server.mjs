import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"
import { fileURLToPath } from "node:url"

import { StoreError } from "../../core/fs-atomic.mjs"
import { readTask } from "../../runtime/store.mjs"
import { createRuntimeTools } from "../../runtime/tools.mjs"
import { createOrchestrator, parseModelSpecifier } from "../../transport/orchestrator.mjs"
import { normalizeSessionKey, parseSessionKeyPlatform } from "../../transport/runner.mjs"
import { DshAcpRunner } from "../../transport/runners/dsh-acp.mjs"
import {
  clearHostAttemptBinding,
  recordHostAttemptBinding,
  resolveBoundAttemptForSession,
} from "../shared/attempt-binding.mjs"
import { createAppUiHandlers, getAppToolDefinitions } from "./app-ui.mjs"

const SUPPORTED_PROTOCOL_VERSIONS = new Set(["2024-11-05", "2025-03-26", "2025-06-18"])
const SUPPORTED_PROTOCOL_VERSION = "2024-11-05"
const DEFAULT_MAX_FRAME_BYTES = 16 * 1024 * 1024
const PACKAGE_RULES_DIR = fileURLToPath(new URL("../../rules", import.meta.url))
// Runtime 不导出该集合；这里只判定是否需要补挂，结算与释锁仍由 Runtime 决定。
const IN_FLIGHT_STATES = new Set(["prepared", "launching", "running", "unknown"])

export const MCP_TOOL_NAMES = Object.freeze([
  "tw-board",
  "tw-unit",
  "tw-dispatch",
  "tw-submit",
  "agent-dispatch",
  "agent-status",
  "tw-config-open",
  "tw-app-config",
])

export const DIRECT_TOOL_DEFINITIONS = Object.freeze([
  {
    name: "agent-dispatch",
    description:
      "轻量异构直派控制（mode=\"direct\"，不建 TWR 任务）：action=\"spawn\" 支持顶层扁平单任务（prompt/title/station/model）或批量 tasks 放飞（严禁循环轮询）；\"followup\" 原会话追问；\"cancel\" 中止探索（严格禁止介入 managed 会话）。",
    inputSchema: {
      type: "object",
      required: ["action"],
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["spawn", "followup", "cancel"], description: "操作类型：spawn / followup / cancel" },
        projectRoot: { type: "string", description: "工作区绝对路径（可选）" },
        prompt: { type: "string", description: "单任务派发（spawn）或追问（followup）提示词" },
        title: { type: "string", description: "单任务展示标题（可选）" },
        station: { type: "string", description: "工位名（scout/architect/builder/reviewer/expert/default），可作单任务默认或批量回落" },
        model: {
          oneOf: [{ type: "string" }, { type: "object" }],
          description: "精确模型（如 \"provider/model[@effort]\"、\"station:<工位>\" 或 {provider, model, effort?}）",
        },
        tasks: {
          oneOf: [
            {
              type: "array",
              minItems: 1,
              maxItems: 8,
              items: {
                oneOf: [
                  {
                    type: "object",
                    required: ["prompt"],
                    additionalProperties: false,
                    properties: {
                      prompt: { type: "string" },
                      title: { type: "string" },
                      station: { type: "string" },
                      model: { oneOf: [{ type: "string" }, { type: "object" }] },
                    },
                  },
                  { type: "string" },
                ],
              },
            },
            { type: "string" },
          ],
          description: "批量派发任务数组（1..8 项，与顶层 prompt 二选一；兼容序列化 JSON 数组字符串）",
        },
        batchId: { type: "string", description: "action=\"cancel\" 时要取消的批次 ID" },
        sessionId: { type: "string", description: "followup 或 cancel 的目标 direct 会话 ID 或 sessionKey" },
        sessionKey: { type: "string", description: "sessionId 的逻辑键别名" },
      },
    },
  },
  {
    name: "agent-status",
    description:
      "纯只读查询自由探索直派批次或会话：仅支持 action=\"status\" | \"result\"（严禁循环轮询）；取消探索请改用 agent-dispatch({ action: \"cancel\" })。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        batchId: { type: "string" },
        sessionId: { type: "string" },
        sessionKey: { type: "string" },
        action: { type: "string", enum: ["status", "result"], default: "status" },
        projectRoot: { type: "string" },
      },
    },
  },
])

const BASE_INSTRUCTIONS =
  "Team-Work Runtime v4 MCP Server：共暴露 8 个工具（tw-board/tw-unit/tw-dispatch/tw-submit 控制工作流，agent-dispatch/agent-status 做只读自由探索与纯只读状态查询，tw-config-open/tw-app-config 查看或管理配置）。审查节点用 tw-dispatch 派发；返工到限按提示用 tw-unit decide，派发后严禁循环轮询。"
export const MCP_INSTRUCTIONS = `${BASE_INSTRUCTIONS}通用模式无主动唤醒推送，放飞后可在必要时手动调用 tw-board 或 agent-status 查询一次状态。`

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function readPackageVersion() {
  try {
    const pkgPath = fileURLToPath(new URL("../../package.json", import.meta.url))
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8"))
    return typeof raw?.version === "string" && raw.version.trim() ? raw.version.trim() : "0.0.0"
  } catch {
    return "0.0.0"
  }
}

function makeRpcError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function toSessionKeyRef(rawId) {
  if (typeof rawId !== "string" || !rawId.trim()) return null
  return rawId.trim()
}

/** 通用配置仅提供默认值与只读状态，不读取或写入任何宿主配置。 */
function createGenericConfigStore({ env }) {
  const configPath = ""
  const runtimeSettingsPath = ""
  const stallMs = Number(env?.TWR_STALL_MS)
  const stallThresholdMs = stallMs >= 10_000 && stallMs <= 86_400_000 ? Math.trunc(stallMs) : 600_000
  const agyNotStartedTimeoutMs = 180_000
  const runtime = { dshSocketPath: "", logDir: "", logLevel: "info", stallThresholdMs, agyNotStartedTimeoutMs }
  const getRuntimeSettings = () => ({ ...runtime, dshSocketPath: env?.TWR_ACP_SOCKET?.trim() || "" })
  return {
    readOnly: true,
    configPath,
    runtimeSettingsPath,
    getState: () => ({
      exists: false,
      corrupt: null,
      configPath,
      runtimeSettingsPath,
      updatedAt: null,
      config: { schema: "twr/v4-host-config", updatedAt: null, stations: {}, runtime: { ...runtime } },
      effectiveRuntime: getRuntimeSettings(),
    }),
    getRuntimeSettings,
    getStallMs: () => stallThresholdMs,
    getAgyNotStartedMs: () => agyNotStartedTimeoutMs,
    resolveSocketCandidates() {
      const dshHome = env?.DSH_HOME?.trim() || path.join(env?.HOME?.trim() || os.homedir(), ".dsh")
      return [...new Set([
        getRuntimeSettings().dshSocketPath,
        path.join(dshHome, "acp-desktop.sock"),
        path.join(dshHome, "acp-web.sock"),
      ].filter(Boolean))]
    },
    async save() {
      throw new StoreError("HOST_CONFIG_UNSUPPORTED", "当前通用模式不支持保存宿主配置")
    },
  }
}

/** 同进程保留会话归属与模式；写操作不跨 await，迟到的旧回执不会覆盖新登记。 */
function createInMemoryMemberRegistry() {
  const members = new Map()
  function findRecords(keyOrId) {
    const key = toSessionKeyRef(keyOrId)
    if (!key) return []
    if (members.has(key)) return [members.get(key)]
    if (key.includes(":")) return []
    return [...members.values()].filter((rec) => rec.hostSessionId === key || rec.conversationId === key)
  }
  function findUniqueRecord(keyOrId) {
    const matches = findRecords(keyOrId)
    if (matches.length > 1) {
      throw new StoreError("AMBIGUOUS_SESSION_ID", "裸会话 ID 命中多个会话，请传入带平台前缀的完整 sessionKey")
    }
    return matches[0] ?? null
  }
  return {
    async registerMemberSession(info = {}) {
      const sessionKey = toSessionKeyRef(info.sessionKey)
      if (!sessionKey) throw new StoreError("INVALID_PARAMS", "registerMemberSession 的 sessionKey 必须是非空字符串")
      const hostSessionId = toSessionKeyRef(info.hostSessionId) ?? sessionKey.slice(sessionKey.indexOf(":") + 1)
      members.set(sessionKey, { ...info, sessionKey, hostSessionId, mode: info.mode === "managed" ? "managed" : "direct", active: info.active !== false })
      return true
    },
    async markMemberSessionSettled(key, { expectedAttemptId = null, expectedTurnSeq = null } = {}) {
      const rec = findUniqueRecord(key)
      if (!rec || (expectedAttemptId !== null && rec.attemptId !== expectedAttemptId) ||
          (expectedTurnSeq !== null && rec.turnSeq !== expectedTurnSeq)) return false
      rec.active = false
      return true
    },
    async revokeMemberSession(key, { expectedAttemptId = null } = {}) {
      const rec = findUniqueRecord(key)
      if (!rec || (expectedAttemptId !== null && rec.attemptId !== expectedAttemptId)) return false
      return members.delete(rec.sessionKey)
    },
    async rollbackManagedAttempt(key, { expectedAttemptId, restoreAttemptId = null } = {}) {
      const rec = findUniqueRecord(key)
      if (rec?.mode !== "managed" || !expectedAttemptId || rec.attemptId !== expectedAttemptId) return false
      rec.active = false
      if (restoreAttemptId) rec.attemptId = restoreAttemptId
      else delete rec.attemptId
      return true
    },
    async lookupMemberByConvId(key) {
      const matches = findRecords(key)
      const rec = matches.find((entry) => entry.active) ?? matches[0]
      return rec ? { ...rec } : null
    },
    async lookupSessionRecord(key) {
      const rec = findUniqueRecord(key)
      return rec ? { ...rec } : null
    },
    async lookupSessionMode(key) { return findUniqueRecord(key)?.mode ?? null },
    async consumeCallerBindingRecord() { return null },
    async listRunningPanelSessions() { return [] },
    async upsertPanelSession() {},
    async appendStreamEvent() {},
    async flushStreams() {},
  }
}

function createNoopLogger() {
  return { info() {}, debug() {}, warn() {}, async flush() {} }
}

function createNoopNotifier() {
  return { enabled: false, socketPath: null, async notify() { return { ok: false, skipped: true } } }
}

/**
 * @typedef {Object} McpHostAdapter 宿主按需提供装配、身份解析和同步结果装饰。
 * @property {string} [id] 宿主标识
 * @property {string} [defaultPlatform] 裸调用会话 ID 的回落前缀
 * @property {(env: object) => string | null} [resolveEnvCallerConvId] 从宿主环境解析调用身份
 * @property {(ctx: {env: object, injected: object}) => object} [createRuntimeDeps] 装配依赖和可选的 readLeadConvId；不得重复构造显式注入项
 * @property {string | (() => string)} [instructionsAppendix] 初始化宿主说明
 * @property {(ctx: {toolName: string, toolArgs: object, result: any}) => any} [decorateToolResult] 成功结果的同步装饰
 */

/**
 * 构建 MCP Server：组装最终 Runner、Orchestrator 与 8 个工具；无适配器时使用通用依赖。
 */
export function createMcpServer({
  input = null,
  output = null,
  env = process.env,
  version = readPackageVersion(),
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
  configStore: injectedConfigStore = null,
  memberRegistry: injectedMemberRegistry = null,
  logger: injectedLogger = null,
  notifier: injectedNotifier = null,
  sidecarClient: injectedSidecarClient = null,
  runners: injectedRunners = null,
  orchestrator: injectedOrchestrator = null,
  runtimeTools: injectedRuntimeTools = null,
  appUi: injectedAppUi = null,
  inspectWorkspaceDirty = null,
  resolveCallerConvId = null,
  readLeadConvIdFn = null,
  userRulesDir = null,
  packageRulesDir = PACKAGE_RULES_DIR,
  autoRecoverRunningSessions = true,
  /** @type {McpHostAdapter | null} */
  hostAdapter = null,
} = {}) {
  const adapterDeps = hostAdapter?.createRuntimeDeps?.({
    env,
    injected: {
      configStore: injectedConfigStore, memberRegistry: injectedMemberRegistry, logger: injectedLogger,
      notifier: injectedNotifier, sidecarClient: injectedSidecarClient, runners: injectedRunners,
    },
  }) ?? {}
  const configStore = injectedConfigStore ?? adapterDeps.configStore ?? createGenericConfigStore({ env })
  const memberRegistry = injectedMemberRegistry ?? adapterDeps.memberRegistry ?? createInMemoryMemberRegistry()
  const logger = injectedLogger ?? adapterDeps.logger ?? createNoopLogger()
  const notifier = injectedNotifier ?? adapterDeps.notifier ?? createNoopNotifier()

  let inputStopping = false
  let outputClosed = false
  let closingPromise = null
  const inFlight = new Set()
  const pendingSideEffects = new Set()
  function trackSideEffect(promise) {
    if (!promise || typeof promise.then !== "function") return promise
    pendingSideEffects.add(promise)
    return promise.finally(() => {
      pendingSideEffects.delete(promise)
    })
  }
  const sidecarClient = injectedSidecarClient ?? adapterDeps.sidecarClient ?? null
  const runners = injectedRunners ?? adapterDeps.runners ?? [new DshAcpRunner({
    requireTwCli: false,
    resolveSocketCandidates: () => configStore.resolveSocketCandidates(),
    logger,
  })]
  const dshAcpRunner = runners.find((r) => r?.platform === "dsh") ?? null

  async function resolveLeadConvId(projectRoot, taskId) {
    if (typeof readLeadConvIdFn === "function") {
      return readLeadConvIdFn({ projectRoot, taskId, env })
    }
    return adapterDeps.readLeadConvId?.({ projectRoot, taskId, env })
  }

  let orchestrator = injectedOrchestrator
  if (!orchestrator) {
    const effectiveUserRules =
      userRulesDir ?? path.join(env?.HOME?.trim() || os.homedir(), ".team-work", "rules")

    orchestrator = createOrchestrator({
      runners,
      rulesDirs: {
        packageRulesDir,
        userRulesDir: effectiveUserRules,
      },
      stallMs: () => configStore.getStallMs(),
      agyNotStartedTimeoutMs: () => configStore.getAgyNotStartedMs?.(),
      getLeadContext: async ({ projectRoot, taskId }) => {
        const convId = await resolveLeadConvId(projectRoot, taskId)
        return { conversationId: convId ?? null }
      },
      onSessionBound: async (bound) => {
        if (!bound?.sessionKey) return
        // 安全登记 Fail-Closed：失败必须传播并中止发送正文
        await memberRegistry.registerMemberSession(bound)
        if (bound.mode === "managed" && bound.projectRoot && bound.taskId && bound.attemptId) {
          await recordHostAttemptBinding(bound.projectRoot, bound.taskId, bound.sessionKey, bound.attemptId)
        }
        await memberRegistry
          .upsertPanelSession({
            sessionId: bound.hostSessionId || bound.sessionKey,
            sessionKey: bound.sessionKey,
            platform: bound.platform,
            mode: bound.mode,
            status: bound.active === false ? (bound.status || "done") : (bound.status || "running"),
            title: bound.title || "",
            model: bound.model || "",
            ...(bound.batchId ? { batchId: bound.batchId } : {}),
            ...(bound.projectRoot ? { projectRoot: bound.projectRoot } : {}),
            ...(bound.taskId ? { taskId: bound.taskId } : {}),
            ...(bound.unitId ? { unitId: bound.unitId } : {}),
            ...(bound.reviewId ? { reviewId: bound.reviewId } : {}),
            ...(bound.attemptId ? { attemptId: bound.attemptId } : {}),
            ...(bound.station ? { station: bound.station } : {}),
            ...(bound.role ? { role: bound.role } : {}),
            ...(bound.leadConversationId ? { leadConversationId: bound.leadConversationId } : {}),
            startedAt: new Date().toISOString(),
          })
          .catch(() => {})
      },
      onSessionRevoked: async (revoked) => {
        if (!revoked?.sessionKey) return
        if (!revoked.isFollowup) {
          await memberRegistry
            .revokeMemberSession(revoked.sessionKey, { expectedAttemptId: revoked.attemptId ?? null })
            .catch(() => {})
        } else if (revoked.mode === "managed" && revoked.attemptId) {
          await memberRegistry
            .rollbackManagedAttempt(revoked.sessionKey, {
              expectedAttemptId: revoked.attemptId,
              restoreAttemptId: revoked.prevAttemptId ?? null,
            })
            .catch(() => {})
        }
        if (revoked.projectRoot && revoked.taskId) {
          await clearHostAttemptBinding(revoked.projectRoot, revoked.taskId, revoked.sessionKey, revoked.attemptId ?? null).catch(() => {})
        }
      },
      getDirectSessionOwner: async (sessionKey) => {
        const rec = await memberRegistry.lookupSessionRecord(sessionKey)
        return rec ? (rec.leadConversationId ?? null) : null
      },
      onProgress: (ev) => {
        const rawSk = ev?.sessionKey || ev?.hostSessionId
        if (!rawSk || !ev?.event || typeof ev.event !== "object") return
        const hostId = typeof rawSk === "string" && rawSk.includes(":") ? rawSk.slice(rawSk.indexOf(":") + 1) : rawSk
        void trackSideEffect(memberRegistry.appendStreamEvent(hostId, ev.event).catch(() => {}))
      },
      onWakeLead: async (event) => {
        if (!event || typeof event !== "object") return
        let conversationId = typeof event.conversationId === "string" ? event.conversationId.trim() : ""
        if (!conversationId && event.projectRoot && event.taskId) {
          conversationId = (await resolveLeadConvId(event.projectRoot, event.taskId)) ?? ""
        }
        if ((event.event === "twr-attempt-settled" || event.event === "twr-attempt-unobserved") && (event.sessionKey || event.attemptId)) {
          const hostId =
            typeof event.sessionKey === "string" && event.sessionKey.includes(":")
              ? event.sessionKey.slice(event.sessionKey.indexOf(":") + 1)
              : event.sessionKey
          if (hostId) {
            if (event.event === "twr-attempt-settled" && event.settlement?.unobserved !== true) {
              await memberRegistry
                .markMemberSessionSettled(event.sessionKey || hostId, { expectedAttemptId: event.attemptId ?? null })
                .catch(() => {})
              if (event.projectRoot && event.taskId && event.sessionKey) {
                await clearHostAttemptBinding(event.projectRoot, event.taskId, event.sessionKey, event.attemptId ?? null).catch(() => {})
              }
            }
            await memberRegistry
              .upsertPanelSession({
                sessionId: hostId,
                status: event.status === "failed" || event.event === "twr-attempt-unobserved" ? "failed" : "done",
                ...(event.error ? { error: event.error } : {}),
                settledAt: new Date().toISOString(),
              })
              .catch(() => {})
            await memberRegistry
              .appendStreamEvent(hostId, {
                kind: "status",
                status: event.status === "failed" || event.event === "twr-attempt-unobserved" ? "failed" : "done",
                ...(event.error ? { error: event.error } : {}),
              })
              .catch(() => {})
          }
        } else if (event.event === "agent-batch-settled" && Array.isArray(event.results)) {
          for (const r of event.results) {
            const sk = r?.sessionKey
            const hostId = typeof sk === "string" && sk.includes(":") ? sk.slice(sk.indexOf(":") + 1) : sk
            if (!hostId) continue
            if (r.confirmedStopped === true) {
              await memberRegistry
                .markMemberSessionSettled(sk || hostId, {
                  ...(typeof r.turnSeq === "number" ? { expectedTurnSeq: r.turnSeq } : {}),
                })
                .catch(() => {})
            }
            await memberRegistry
              .upsertPanelSession({
                sessionId: hostId,
                status: r.status || "done",
                ...(r.error ? { error: r.error } : {}),
                ...(r.lastReplyPreview ? { lastReplyPreview: r.lastReplyPreview } : {}),
                settledAt: new Date().toISOString(),
              })
              .catch(() => {})
            await memberRegistry
              .appendStreamEvent(hostId, {
                kind: "status",
                status: r.status === "failed" ? "failed" : "done",
                ...(r.error ? { error: r.error } : {}),
              })
              .catch(() => {})
          }
        }
        const enriched = {
          ...event,
          ...(conversationId ? { conversationId } : {}),
        }
        await notifier.notify(enriched)
      },
      logger,
    })
  }

  const runtimeTools =
    injectedRuntimeTools ?? createRuntimeTools({ orchestrator, inspectWorkspaceDirty })
  if (typeof orchestrator.attachRuntime === "function") {
    orchestrator.attachRuntime(runtimeTools)
  }

  const appUi = injectedAppUi ?? createAppUiHandlers({ configStore, orchestrator, sidecarClient, dshRunner: dshAcpRunner, env })

  const reattachingKeys = new Set()
  let recoveryPromise = null

  function logRecoveryError(error) {
    logger?.info?.("mcp-session-recovery-failed", {
      detail: { code: error?.code ?? null, error: String(error?.message ?? error) },
    })
  }

  async function closeRecoveredPanel(panel, sessionKey, status, expected) {
    if (inputStopping) return
    const updated = await memberRegistry.upsertPanelSession({
      sessionId: panel.sessionId, status, settledAt: new Date().toISOString(),
    }, { expectedPanelSession: panel })
    if (updated !== false) await memberRegistry.markMemberSessionSettled(sessionKey, expected)
  }

  function recoveryRootKey(absoluteRoot) {
    try { return fs.realpathSync(absoluteRoot) } catch { return absoluteRoot }
  }

  async function readRecoveryTask(projectRoot, taskId) {
    try { return (await readTask(projectRoot, taskId)).task } catch (error) {
      if (error?.code === "TASK_NOT_FOUND") return null
      throw error
    }
  }

  /** 交卷与启动扫描共享占位；读取权威快照期间不允许同一轮次重入。 */
  async function ensureAttemptReattached({ projectRoot, taskId, attemptId, sessionKey, panel = null }) {
    if (inputStopping || !toSessionKeyRef(projectRoot) || !path.isAbsolute(projectRoot) ||
        !toSessionKeyRef(taskId) || !toSessionKeyRef(attemptId) || !sessionKey) return
    // 物理路径只用于去重；回调必须沿用原绝对路径查找宿主 Lead 映射。
    const absoluteRoot = path.resolve(projectRoot)
    const rootKey = recoveryRootKey(absoluteRoot)
    const key = JSON.stringify([rootKey, taskId, attemptId])
    if (reattachingKeys.has(key)) return
    reattachingKeys.add(key)
    try {
      let task = await readRecoveryTask(absoluteRoot, taskId)
      if (inputStopping) return
      let att = task?.attempts?.[attemptId]
      if (att?.launchPending === true) {
        // 复用 Runtime 的活进程保护与冷遗留对账，不自行清除启动标记。
        if (att.sessionKey && att.sessionKey !== sessionKey) return
        await runtimeTools.reconcileTask(absoluteRoot, taskId, { attemptIds: [attemptId] })
        task = await readRecoveryTask(absoluteRoot, taskId)
        att = task?.attempts?.[attemptId]
        if (inputStopping || att?.launchPending === true) return
        if (!panel && !IN_FLIGHT_STATES.has(att?.transportState)) {
          const runningPanels = await memberRegistry.listRunningPanelSessions?.() ?? []
          panel = runningPanels.find((entry) => entry.mode === "managed" && entry.sessionKey === sessionKey &&
            entry.taskId === taskId && entry.attemptId === attemptId && typeof entry.projectRoot === "string" &&
            recoveryRootKey(path.resolve(entry.projectRoot)) === rootKey)
        }
      }
      if (!IN_FLIGHT_STATES.has(att?.transportState)) {
        if (panel) await closeRecoveredPanel(panel, sessionKey, att?.transportState === "settled" ? "done" : "failed", {
          expectedAttemptId: attemptId,
        })
        return
      }
      if (att.sessionKey !== sessionKey || !orchestrator.reattachManagedAttempt) return
      const member = await memberRegistry.lookupSessionRecord(sessionKey)
      if (inputStopping || (member && (member.mode !== "managed" || member.attemptId !== attemptId))) return
      const needsFollowupProof = parseSessionKeyPlatform(sessionKey) === "agy" &&
        att.isFollowup === true && att.observedRunning !== true
      const baseline = needsFollowupProof ? (att.inspectBaseline ?? { unknown: true, requireProgress: true }) : null
      orchestrator.reattachManagedAttempt({
        projectRoot: absoluteRoot, taskId, attemptId, sessionKey,
        sessionRef: task.sessions?.[sessionKey],
        unitId: att.unitId, reviewId: att.reviewId, role: att.role,
        leadConversationId: member?.leadConversationId ?? panel?.leadConversationId ?? null,
        ...(baseline?.requireProgress === true ? {
          initialSawRunning: false,
          baselineStepCount: baseline.stepCount,
          baselineAssistantCount: baseline.assistantCount,
          baselineUnknown: baseline.unknown === true,
        } : {}),
      })
    } finally {
      reattachingKeys.delete(key)
    }
  }

  async function recoverPanelSession(panel) {
    if (inputStopping) return
    const sessionKey = normalizeSessionKey(panel.sessionKey)
    const platform = parseSessionKeyPlatform(sessionKey)
    const hostSessionId = platform && sessionKey.slice(sessionKey.indexOf(":") + 1)
    if (!hostSessionId) return
    if (panel.mode === "managed") {
      await ensureAttemptReattached({ ...panel, sessionKey, panel })
      return
    }
    if (panel.mode !== "direct" || orchestrator.hasActiveDirectSession?.(sessionKey)) return
    const member = await memberRegistry.lookupSessionRecord(sessionKey)
    if (inputStopping || (member && member.mode !== "direct") || orchestrator.hasActiveDirectSession?.(sessionKey)) return
    const obs = await orchestrator.inspectSession({ sessionKey, platform, hostSessionId, runner: member?.runnerId })
    if (orchestrator.hasActiveDirectSession?.(sessionKey)) return
    if (obs?.state === "stopped" || obs?.state === "missing" || obs?.state === "error") {
      await closeRecoveredPanel(panel, sessionKey, obs.state === "stopped" ? "done" : "failed", {
        expectedTurnSeq: member?.turnSeq ?? null,
      })
    }
  }

  /** 异步扫描一次；同一进程的并发调用共享本次扫描，关闭时由副作用队列排空。 */
  function recoverRunningSessions() {
    if (recoveryPromise) return recoveryPromise
    if (inputStopping) return Promise.resolve()
    recoveryPromise = trackSideEffect(Promise.resolve().then(async () => {
      if (inputStopping) return
      const sessions = await memberRegistry.listRunningPanelSessions?.() ?? []
      for (const mode of ["managed", "direct"]) {
        for (const panel of sessions) {
          if (panel.mode === mode) await recoverPanelSession(panel).catch(logRecoveryError)
        }
      }
    }).catch(logRecoveryError)).finally(() => { recoveryPromise = null })
    return recoveryPromise
  }

  const allToolDefinitions = Object.freeze([
    ...runtimeTools.definitions,
    ...DIRECT_TOOL_DEFINITIONS,
    ...getAppToolDefinitions(),
  ])
  if (allToolDefinitions.length !== MCP_TOOL_NAMES.length) {
    throw new Error(`MCP 工具数量 (${allToolDefinitions.length}) 与预期 (${MCP_TOOL_NAMES.length}) 不一致`)
  }

  const RUNTIME_TOOL_SET = new Set(runtimeTools.definitions.map((d) => d.name))
  const MEMBER_ALLOWED_SET = new Set(["tw-submit", "tw-board"])

  function resolveEnvCallerId() {
    return toSessionKeyRef(hostAdapter?.resolveEnvCallerConvId?.(env)) || toSessionKeyRef(env?.TWR_CALLER_SESSION_ID)
  }

  async function resolveCallerSessionKey(convId, knownRecord = null) {
    const trimmed = toSessionKeyRef(convId)
    if (!trimmed || trimmed.includes(":")) return trimmed
    const rec = knownRecord ?? await memberRegistry.lookupMemberByConvId(trimmed)
    return rec?.sessionKey || (hostAdapter?.defaultPlatform ? `${hostAdapter.defaultPlatform}:${trimmed}` : trimmed)
  }

  async function resolveInvocationBinding(toolName, args) {
    if (typeof resolveCallerConvId === "function") {
      const custom = await resolveCallerConvId(toolName, args)
      if (typeof custom === "string" && custom.trim()) {
        return { conversationId: custom.trim(), attemptId: null }
      }
      if (custom && typeof custom === "object" && typeof custom.conversationId === "string" && custom.conversationId.trim()) {
        return {
          conversationId: custom.conversationId.trim(),
          attemptId: typeof custom.attemptId === "string" && custom.attemptId.trim() ? custom.attemptId.trim() : null,
        }
      }
    }
    let consumed = null
    if (toolName === "tw-submit") {
      consumed = await memberRegistry.consumeCallerBindingRecord(toolName, args)
    } else {
      try {
        consumed = await memberRegistry.consumeCallerBindingRecord(toolName, args)
      } catch (err) {
        logger?.info?.("caller-binding-consume-fallback", {
          detail: { toolName, code: err?.code ?? null, error: String(err?.message ?? err) },
        })
      }
    }
    if (consumed?.conversationId) return consumed
    const envConv = resolveEnvCallerId()
    return envConv ? { conversationId: envConv, attemptId: null } : null
  }

  async function assertNotMemberForForbiddenTool(toolName, args) {
    if (MEMBER_ALLOWED_SET.has(toolName)) return null
    const binding = await resolveInvocationBinding(toolName, args)
    const convId = binding?.conversationId ?? null
    if (!convId) {
      return null
    }
    const memberRec = await memberRegistry.lookupMemberByConvId(convId)
    if (memberRec) {
      throw new StoreError(
        "FORBIDDEN_FOR_MEMBER",
        `受控执行成员会话 (${convId}) 禁止调用工具：${toolName}`,
      )
    }
    return convId
  }

  const isManagedSession = async (sk) => (await memberRegistry.lookupSessionMode(sk)) === "managed"
  const isKnownDirectSession = async (sk) => (await memberRegistry.lookupSessionMode(sk)) === "direct"

  async function dispatchToolCall(toolName, toolArgs = {}) {
    if (!MCP_TOOL_NAMES.includes(toolName)) {
      throw makeRpcError(-32602, `未知的 MCP 工具：${toolName}`)
    }

    if (toolName === "tw-submit") {
      const binding = await resolveInvocationBinding(toolName, toolArgs)
      const convId = binding?.conversationId ?? null
      const callerSessionKey = await resolveCallerSessionKey(convId)
      if (!callerSessionKey) {
        throw new StoreError("MISSING_CALLER_SESSION", "tw-submit 缺少真实绑定调用会话 callerSessionKey，拒绝无身份交卷")
      }
      const frozenAttemptId = binding?.attemptId ?? null
      let boundAttemptId = null
      if (callerSessionKey && typeof toolArgs.projectRoot === "string" && typeof toolArgs.taskId === "string") {
        boundAttemptId = await resolveBoundAttemptForSession(
          toolArgs.projectRoot,
          toolArgs.taskId,
          callerSessionKey,
          { expectedAttemptId: frozenAttemptId },
        )
      }
      const result = await runtimeTools.executeTool("tw-submit", toolArgs, {
        isMember: true,
        ...(callerSessionKey ? { callerSessionKey } : {}),
        ...(boundAttemptId ? { boundAttemptId } : {}),
      })
      if (result?.ok === true && boundAttemptId) {
        await trackSideEffect(ensureAttemptReattached({
          projectRoot: toolArgs.projectRoot, taskId: toolArgs.taskId, attemptId: boundAttemptId,
          sessionKey: callerSessionKey,
        }).catch(logRecoveryError))
      }
      return result
    }

    const callerConvId = await assertNotMemberForForbiddenTool(toolName, toolArgs)

    if (RUNTIME_TOOL_SET.has(toolName)) {
      let isMember = false
      let callerSessionKey = ""
      let leadConversationId = null
      if (toolName === "tw-board") {
        const boardBind = await resolveInvocationBinding("tw-board", toolArgs)
        const conv = boardBind?.conversationId ?? null
        if (conv) {
          const rec = await memberRegistry.lookupMemberByConvId(conv)
          if (rec) {
            isMember = true
            callerSessionKey = await resolveCallerSessionKey(conv, rec)
          }
        }
      } else if (toolName === "tw-dispatch") {
        const leadConv = callerConvId ?? (await resolveLeadConvId(toolArgs.projectRoot, toolArgs.taskId))
        if (leadConv) {
          callerSessionKey = await resolveCallerSessionKey(leadConv)
          leadConversationId = leadConv
        }
      }
      return runtimeTools.executeTool(toolName, toolArgs, {
        isMember,
        ...(callerSessionKey ? { callerSessionKey } : {}),
        ...(leadConversationId ? { leadConversationId } : {}),
      })
    }

    function parseDirectSpawnMembers(args) {
      if (Object.hasOwn(args, "tier")) {
        throw new StoreError("INVALID_PARAMS", "tier 参数已在 v4 废除，请改用 station 或精确 provider/model")
      }
      const defaultStation = typeof args.station === "string" && args.station.trim() ? args.station.trim() : null
      if (defaultStation && /^tier:/i.test(defaultStation)) {
        throw new StoreError("INVALID_PARAMS", "tier 参数已在 v4 废除，请改用 station 或精确 provider/model")
      }

      let rawTasks
      if (args.tasks !== undefined) {
        if (typeof args.prompt === "string" && args.prompt.trim()) {
          throw new StoreError("INVALID_PARAMS", "agent-dispatch(spawn) 不能同时传顶层 prompt 与 tasks，请二选一")
        }
        let parsedTasks = args.tasks
        if (typeof parsedTasks === "string") {
          try {
            parsedTasks = JSON.parse(parsedTasks.trim())
          } catch {
            throw new StoreError("INVALID_PARAMS", "agent-dispatch(spawn) tasks JSON 字符串解析失败，必须是非空任务数组")
          }
        }
        if (!Array.isArray(parsedTasks) || parsedTasks.length === 0) {
          throw new StoreError("INVALID_PARAMS", "agent-dispatch(spawn) 的 tasks 必须是非空数组")
        }
        rawTasks = parsedTasks.map((item, idx) => {
          if (typeof item === "string" && item.trim().startsWith("{")) {
            try {
              const obj = JSON.parse(item.trim())
              if (!isPlainObject(obj)) throw new StoreError("INVALID_PARAMS", `tasks[${idx}] 必须是对象`)
              return obj
            } catch (err) {
              if (err instanceof StoreError) throw err
              throw new StoreError("INVALID_PARAMS", `tasks[${idx}] JSON 字符串解析失败`)
            }
          }
          return item
        })
      } else {
        if (typeof args.prompt !== "string" || !args.prompt.trim()) {
          throw new StoreError("INVALID_PARAMS", "agent-dispatch(spawn) 必须提供顶层 prompt 或非空 tasks 数组")
        }
        rawTasks = [
          {
            prompt: args.prompt,
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(defaultStation ? { station: defaultStation } : {}),
            ...(args.model !== undefined ? { model: args.model } : {}),
          },
        ]
      }

      return rawTasks.map((t, idx) => {
        if (!isPlainObject(t)) {
          throw new StoreError("INVALID_PARAMS", `tasks[${idx}] 必须是对象`)
        }
        if (Object.hasOwn(t, "tier")) {
          throw new StoreError("INVALID_PARAMS", `tasks[${idx}].tier 参数已在 v4 废除，请改用 station 或精确 provider/model`)
        }
        if (typeof t.station === "string" && /^tier:/i.test(t.station.trim())) {
          throw new StoreError("INVALID_PARAMS", `tasks[${idx}].station 中的 "${t.station}" 语法已在 v4 废除，请改用 station 或精确 provider/model`)
        }
        if (typeof t.model === "string" && /^tier:/i.test(t.model.trim())) {
          throw new StoreError("INVALID_PARAMS", `tasks[${idx}].model 中的 "${t.model}" 语法已在 v4 废除，请改用 station 或精确 provider/model`)
        }
        if (t.model && typeof t.model === "object" && !Array.isArray(t.model)) {
          if (
            Object.hasOwn(t.model, "tier") ||
            /^tier:/i.test(String(t.model.provider ?? "").trim()) ||
            /^tier:/i.test(String(t.model.model ?? t.model.modelName ?? "").trim())
          ) {
            throw new StoreError("INVALID_PARAMS", `tasks[${idx}].model 对象中的 tier 语法已在 v4 废除，请改用 station 或精确 provider/model`)
          }
        }
        const isStationModel = typeof t.model === "string" && /^station:/i.test(t.model.trim())
        const normalizedModel = isStationModel ? t.model.trim() : parseModelSpecifier(t.model)
        const station =
          typeof t.station === "string" && t.station.trim()
            ? t.station.trim()
            : (!isStationModel ? defaultStation : null)
        return {
          prompt: t.prompt,
          ...(t.title ? { title: t.title } : {}),
          ...(station ? { station } : {}),
          ...(normalizedModel ? { model: normalizedModel } : {}),
        }
      })
    }

    async function resolveDirectSessionTarget(args) {
      const rawTarget = toSessionKeyRef(args.sessionKey) ?? toSessionKeyRef(args.sessionId)
      const recovered = rawTarget ? await memberRegistry.lookupSessionRecord(rawTarget) : null
      return {
        resolvedKey: recovered?.sessionKey ?? rawTarget,
        recovered,
        callerLeadConversationId: callerConvId ?? resolveEnvCallerId(),
      }
    }

    if (toolName === "agent-dispatch") {
      const action = typeof toolArgs.action === "string" ? toolArgs.action.trim() : ""
      if (action === "spawn") {
        const members = parseDirectSpawnMembers(toolArgs)
        const leadConversationId = callerConvId ?? resolveEnvCallerId()
        return orchestrator.spawnDirectBatch({
          projectRoot: toolArgs.projectRoot,
          leadConversationId,
          members,
        })
      }
      if (action === "followup") {
        const { resolvedKey, recovered, callerLeadConversationId } = await resolveDirectSessionTarget(toolArgs)
        return orchestrator.followupDirectSession({
          sessionKey: resolvedKey,
          prompt: toolArgs.prompt,
          leadConversationId: callerLeadConversationId,
          callerLeadConversationId,
          expectedLeadConversationId: recovered?.leadConversationId ?? null,
          recoveredRecord: recovered,
          isManagedSession,
          isKnownDirectSession,
        })
      }
      if (action === "cancel") {
        const { resolvedKey, recovered, callerLeadConversationId } = await resolveDirectSessionTarget(toolArgs)
        return orchestrator.queryDirectStatus({
          batchId: typeof toolArgs.batchId === "string" ? toolArgs.batchId.trim() : null,
          sessionKey: resolvedKey,
          action: "cancel",
          callerLeadConversationId,
          expectedLeadConversationId: recovered?.leadConversationId ?? null,
          isManagedSession,
          isKnownDirectSession,
        })
      }
      throw new StoreError("INVALID_PARAMS", 'agent-dispatch action 仅支持 "spawn" | "followup" | "cancel"')
    }

    if (toolName === "agent-status") {
      const act = toolArgs.action ?? "status"
      if (act !== "status" && act !== "result") {
        throw new StoreError(
          "INVALID_PARAMS",
          'agent-status 为纯只读查询工具，仅支持 action: "status" | "result"；如需取消请改用 agent-dispatch({ action: "cancel", ... })',
        )
      }
      const { resolvedKey, recovered, callerLeadConversationId } = await resolveDirectSessionTarget(toolArgs)
      return orchestrator.queryDirectStatus({
        batchId: typeof toolArgs.batchId === "string" ? toolArgs.batchId.trim() : null,
        sessionKey: resolvedKey,
        action: act,
        callerLeadConversationId,
        expectedLeadConversationId: recovered?.leadConversationId ?? null,
        isManagedSession,
        isKnownDirectSession,
      })
    }

    if (toolName === "tw-config-open") {
      return appUi.openConfig()
    }

    if (toolName === "tw-app-config") {
      return appUi.handleAppConfig(toolArgs)
    }

    throw makeRpcError(-32602, `未处理的 MCP 工具：${toolName}`)
  }

  /**
   * 处理单条 JSON-RPC 2.0 消息；纯通知返回 null，其余返回响应对象。
   */
  async function handleJsonRpcMessage(msg) {
    if (!isPlainObject(msg)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "无效请求" } }
    }
    const hasId = Object.hasOwn(msg, "id") && msg.id !== undefined
    const method = msg.method
    if (!hasId) return null

    if (typeof method !== "string" || !method) {
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32600, message: "请求缺少有效 method" } }
    }

    try {
      let result
      if (method === "initialize") {
        if (msg.params !== undefined && !isPlainObject(msg.params)) {
          throw makeRpcError(-32602, "initialize params 必须是对象")
        }
        const reqVersion = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion.trim() : ""
        const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.has(reqVersion)
          ? reqVersion
          : SUPPORTED_PROTOCOL_VERSION
        const appendix = typeof hostAdapter?.instructionsAppendix === "function"
          ? hostAdapter.instructionsAppendix()
          : hostAdapter?.instructionsAppendix
        result = {
          protocolVersion: negotiatedVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false },
          },
          serverInfo: {
            name: "team-work-runtime",
            version,
          },
          instructions: appendix ? `${BASE_INSTRUCTIONS}\n${appendix}` : MCP_INSTRUCTIONS,
        }
      } else if (method === "ping") {
        result = {}
      } else if (method === "resources/list") {
        result = { resources: appUi.listResources() }
      } else if (method === "resources/read") {
        if (!isPlainObject(msg.params) || typeof msg.params.uri !== "string" || !msg.params.uri.trim()) {
          throw makeRpcError(-32602, "resources/read params.uri 必须是非空字符串")
        }
        result = await appUi.readResource(msg.params.uri.trim())
      } else if (method === "tools/list") {
        result = { tools: allToolDefinitions }
      } else if (method === "tools/call") {
        if (!isPlainObject(msg.params) || typeof msg.params.name !== "string" || !msg.params.name) {
          throw makeRpcError(-32602, "tools/call params.name 必须是非空字符串")
        }
        if (msg.params.arguments !== undefined && !isPlainObject(msg.params.arguments)) {
          throw makeRpcError(-32602, "tools/call params.arguments 必须是 JSON 对象")
        }
        const toolName = msg.params.name
        const toolArgs = msg.params.arguments ?? {}
        let payload
        try {
          payload = await dispatchToolCall(toolName, toolArgs)
        } catch (toolErr) {
          if (typeof toolErr?.code === "number") throw toolErr
          const errCode =
            typeof toolErr?.code === "string" && toolErr.code.trim()
              ? toolErr.code.trim()
              : "TOOL_EXECUTION_ERROR"
          payload = { ok: false, code: errCode, message: String(toolErr?.message ?? toolErr) }
        }
        const isError = payload?.ok === false
        if (!isError && hostAdapter?.decorateToolResult) {
          try {
            payload = hostAdapter.decorateToolResult({ toolName, toolArgs, result: payload }) ?? payload
          } catch (err) {
            logger?.info?.("mcp-result-decoration-failed", {
              detail: { toolName, error: String(err?.message ?? err) },
            })
          }
        }
        const textOut =
          payload && typeof payload === "object" && typeof payload.markdown === "string"
            ? payload.markdown
            : JSON.stringify(payload, null, 2)
        result = {
          content: [{ type: "text", text: textOut }],
          structuredContent: payload,
          ...(isError ? { isError: true } : {}),
        }
      } else {
        return {
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `未知的 MCP 方法：${method}` },
        }
      }
      return { jsonrpc: "2.0", id: msg.id, result }
    } catch (error) {
      logger?.info?.("mcp-request-error", { detail: { method, error: String(error?.message ?? error) } })
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: typeof error?.code === "number" ? error.code : -32603,
          message: String(error?.message ?? error),
        },
      }
    }
  }

  let stdioStarted = false
  let decoder = null
  let buf = ""
  let rejectingOversized = false
  let writeChain = Promise.resolve()
  let readChain = Promise.resolve()
  let onDataRef = null
  let onEndRef = null

  function sendStreamMessage(msg) {
    if (outputClosed || !output) return Promise.resolve()
    const line = JSON.stringify(msg) + "\n"
    writeChain = writeChain.then(
      () =>
        new Promise((resolve) => {
          if (outputClosed || output.destroyed) {
            resolve()
            return
          }
          let settled = false
          let writeCbDone = false
          let drained = false
          let needDrain = false
          let onDrainRef = null
          const done = () => {
            if (settled) return
            settled = true
            if (onDrainRef) output.off?.("drain", onDrainRef)
            output.off?.("close", done)
            output.off?.("error", done)
            resolve()
          }
          const tryFinish = () => {
            if (writeCbDone && (!needDrain || drained)) done()
          }
          output.on("close", done)
          output.on("error", done)
          try {
            const ok = output.write(line, "utf8", () => {
              writeCbDone = true
              tryFinish()
            })
            if (!ok) {
              needDrain = true
              onDrainRef = () => {
                drained = true
                tryFinish()
              }
              output.once("drain", onDrainRef)
            }
          } catch {
            done()
          }
        }),
    )
    return writeChain
  }

  function startStdio(streamIn = input ?? process.stdin, streamOut = output ?? process.stdout) {
    if (stdioStarted) return
    stdioStarted = true
    input = streamIn
    output = streamOut
    decoder = new StringDecoder("utf8")

    function enqueueValidLines(validLines) {
      if (validLines.length === 0) return
      readChain = readChain.then(async () => {
        for (const line of validLines) {
          let msg
          try {
            msg = JSON.parse(line)
          } catch {
            await sendStreamMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })
            continue
          }
          const p = handleJsonRpcMessage(msg)
            .then((res) => (res ? sendStreamMessage(res) : null))
            .catch((err) => {
              logger?.info?.("mcp-dispatch-error", { detail: String(err?.message ?? err) })
            })
            .finally(() => {
              inFlight.delete(p)
            })
          inFlight.add(p)
        }
      })
    }

    onDataRef = (chunk) => {
      if (inputStopping || rejectingOversized) return
      buf += typeof chunk === "string" ? chunk : decoder.write(chunk)
      if (!buf.includes("\n")) {
        if (Buffer.byteLength(buf, "utf8") > maxFrameBytes) {
          rejectingOversized = true
          buf = ""
          readChain = readChain
            .then(() => sendStreamMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "单帧长度超出限制" } }))
            .catch(() => {})
          void readChain.then(() => close())
        }
        return
      }
      const parts = buf.split("\n")
      buf = parts.pop() ?? ""
      const validBeforeOversize = []
      let hitOversize = false
      for (const rawLine of parts) {
        if (Buffer.byteLength(rawLine, "utf8") > maxFrameBytes) {
          hitOversize = true
          break
        }
        const trimmed = rawLine.trim()
        if (trimmed) validBeforeOversize.push(trimmed)
      }
      enqueueValidLines(validBeforeOversize)
      if (hitOversize || Buffer.byteLength(buf, "utf8") > maxFrameBytes) {
        rejectingOversized = true
        buf = ""
        readChain = readChain
          .then(() => sendStreamMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "单帧长度超出限制" } }))
          .catch(() => {})
        void readChain.then(() => close())
      }
    }

    onEndRef = () => {
      void close()
    }
    input.on("data", onDataRef)
    input.on("end", onEndRef)
    input.on("close", onEndRef)
  }

  async function close() {
    if (closingPromise) return closingPromise
    inputStopping = true
    closingPromise = (async () => {
      if (input && onDataRef) input.off?.("data", onDataRef)
      if (input && onEndRef) {
        input.off?.("end", onEndRef)
        input.off?.("close", onEndRef)
      }
      try { decoder?.end() } catch {}
      await readChain
      await Promise.allSettled([...inFlight])
      await writeChain
      outputClosed = true
      try { await orchestrator?.drain?.() } catch {}
      try { orchestrator?.close?.() } catch {}
      try { await orchestrator?.drain?.() } catch {}
      while (pendingSideEffects.size > 0) {
        await Promise.allSettled([...pendingSideEffects])
      }
      try { await memberRegistry?.flushStreams?.() } catch {}
      try { await logger?.flush?.() } catch {}
    })()
    return closingPromise
  }

  if (input && output) {
    startStdio(input, output)
  }
  if (autoRecoverRunningSessions) void recoverRunningSessions()

  return {
    toolDefinitions: allToolDefinitions,
    handleJsonRpcMessage,
    startStdio,
    recoverRunningSessions,
    close,
    orchestrator,
    runtimeTools,
    configStore,
    memberRegistry,
    appUi,
  }
}

export function runStdioServer(options = {}) {
  const srv = createMcpServer({
    input: process.stdin,
    output: process.stdout,
    ...options,
  })
  const shutdown = () => {
    void srv.close().finally(() => {
      process.exitCode = 0
    })
  }
  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
  return srv
}
