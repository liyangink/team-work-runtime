import { AsyncLocalStorage } from "node:async_hooks"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { StoreError } from "../../core/fs-atomic.mjs"
import { readTask } from "../../runtime/store.mjs"
import { createRuntimeTools } from "../../runtime/tools.mjs"
import { createOrchestrator } from "../../transport/orchestrator.mjs"
import { DshLocalRunner } from "../../transport/runners/dsh-local.mjs"
import {
  clearHostAttemptBinding,
  readHostAttemptBinding,
  recordHostAttemptBinding,
  resolveBoundAttemptForSession,
} from "../shared/attempt-binding.mjs"
import { createMemberMessageGuard } from "./member-message-guard.mjs"
import { Config, readDshStationsSnapshot, renderDshSystemPromptSection, SETTINGS_NS } from "./settings.mjs"
import { registerDshSkill } from "./skill.mjs"

export { Config, SETTINGS_NS, readDshStationsSnapshot, renderDshSystemPromptSection }
export const name = SETTINGS_NS
export const inject = ["subagents", "skills", "tools"]

const PACKAGE_RULES_DIR = fileURLToPath(new URL("../../rules", import.meta.url))
const TOOLS_REQUIRING_PROJECT_ROOT = new Set(["tw-board", "tw-unit", "tw-dispatch", "tw-submit"])
const TOOL_OUTPUT_SCHEMA = Object.freeze({
  type: "object",
  additionalProperties: true,
  properties: {
    ok: { type: "boolean" },
    code: { type: "string" },
    message: { type: "string" },
    markdown: { type: "string" },
  },
})

function resolveExecCwd(exec, workingDirectory = null) {
  if (workingDirectory && exec?.agent?.session && typeof workingDirectory.get === "function") {
    try {
      const wd = workingDirectory.get(exec.agent.session)
      if (typeof wd === "string" && wd.trim()) return path.resolve(wd.trim())
    } catch {}
  }
  const candidates = [exec?.agent?.session?.header?.cwd, exec?.agent?.session?.header?.meta?.cwd]
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return path.resolve(candidate.trim())
  }
  return null
}

function normalizeStructuredError(error) {
  const code = typeof error?.code === "string" && error.code.trim() ? error.code.trim() : "RUNTIME_ERROR"
  return {
    ok: false,
    code,
    message: String(error?.message ?? error),
    ...(Array.isArray(error?.details) && error.details.length > 0 ? { details: error.details } : {}),
  }
}

function pickToolResultOutput(res) {
  if (res && typeof res === "object" && typeof res.markdown === "string") {
    return [{ type: "text", text: res.markdown }]
  }
  return [{ type: "text", text: JSON.stringify(res, null, 2) }]
}

/**
 * DSH 原生插件入口：直接装配 DshLocalRunner + createOrchestrator + createRuntimeTools，不走任何 MCP/Socket 进程。
 */
export async function apply(ctx, config = {}, deps = {}) {
  const disposers = []
  const optional = (svcName) => {
    try {
      return typeof ctx?.get === "function" ? ctx.get(svcName) : ctx?.[svcName]
    } catch {
      return undefined
    }
  }
  const logger = optional("logger") ?? null
  const managedSessionKeys = new Set()
  const activeAttemptBySessionKey = new Map()
  const parentAgentBySessionId = new Map()
  const execStorage = new AsyncLocalStorage()
  const messageGuard = createMemberMessageGuard({
    resolveName: (agent, name, signal) => ctx.subagents.resolveName(agent, name, signal),
    readTask: async (projectRoot, taskId) => (await readTask(projectRoot, taskId)).task,
    getActiveAttemptId: (sessionKey) => activeAttemptBySessionKey.get(sessionKey),
  })
  disposers.push(messageGuard.dispose)

  try {
    const settings = optional("settings")
    if (typeof settings?.configure === "function") {
      disposers.push(settings.configure({ auto: false }))
    }
  } catch (err) {
    logger?.warn?.(`team-work-dsh: 配置页策略注册失败：${String(err?.message ?? err)}`)
  }

  const userRulesDir = deps.userRulesDir ?? path.join(os.homedir(), ".team-work", "rules")
  const packageRulesDir = deps.packageRulesDir ?? PACKAGE_RULES_DIR

  function resolveProfileName() {
    const profileCtx = optional("profileContext")
    const nameStr = typeof profileCtx?.name === "string" ? profileCtx.name.trim() : ""
    return nameStr || "default"
  }

  const getHostContext = () => {
    const activeExec = execStorage.getStore() ?? null
    const sessions = optional("sessions")
    const subagents = optional("subagents")
    const llm = optional("llm")
    const agents = optional("agents")
    const sessionPersistence = optional("sessionPersistence")
    const getLeadSessionId = optional("getLeadSessionId")
    const fallbackParent =
      typeof getLeadSessionId === "function"
        ? getLeadSessionId()
        : (typeof sessions?.currentSessionId === "string" ? sessions.currentSessionId : null)
    const parentSessionId = activeExec?.parentSessionId || fallbackParent || null

    const listHostModels = async () => {
      if (typeof deps.listHostModels === "function") return (await deps.listHostModels()) ?? []
      if (typeof deps.listAvailableModels === "function") return (await deps.listAvailableModels()) ?? []
      if (typeof llm?.listProviders === "function" && typeof llm?.listModels === "function") {
        let providersRaw = []
        try {
          providersRaw = await Promise.resolve(llm.listProviders())
        } catch {}
        const providers = Array.isArray(providersRaw) ? providersRaw : (providersRaw?.providers ?? [])
        const out = []
        for (const p of providers) {
          const providerId = typeof p === "string" ? p.trim() : String(p?.id ?? p?.provider ?? "").trim()
          if (!providerId) continue
          let modRaw = []
          try {
            modRaw = await Promise.resolve(llm.listModels(providerId))
          } catch {}
          const mods = Array.isArray(modRaw) ? modRaw : (modRaw?.models ?? [])
          for (const m of mods) {
            const modelId = typeof m === "string" ? m.trim() : String(m?.id ?? m?.model ?? "").trim()
            if (!modelId) continue
            out.push({
              provider: providerId,
              model: modelId,
              ...(m?.family ? { family: m.family } : {}),
            })
          }
        }
        return out
      }
      if (typeof subagents?.listModels === "function") return (await subagents.listModels()) ?? []
      if (typeof subagents?.listAvailableModels === "function") return (await subagents.listAvailableModels()) ?? []
      return []
    }

    return {
      ctx,
      sessions,
      subagents,
      llm,
      agents,
      sessionPersistence,
      parentAgent: activeExec?.parentAgent ?? null,
      parentSessionId,
      resolveParentAgent: (pid) =>
        (typeof agents?.get === "function" ? agents.get(pid) : null) ??
        (activeExec?.parentAgent?.id === pid ? activeExec.parentAgent : null) ??
        parentAgentBySessionId.get(pid) ??
        null,
      signal: activeExec?.signal ?? null,
      readProfileStations: () => ({
        profile: resolveProfileName(),
        stations: readDshStationsSnapshot(ctx, config),
      }),
      listHostModels,
    }
  }

  const dshLocalRunner = new DshLocalRunner({
    getHostContext,
    ...(typeof deps.idGenerator === "function" ? { idGenerator: deps.idGenerator } : {}),
  })

  const orchestrator = createOrchestrator({
    runners: [dshLocalRunner],
    rulesDirs: {
      packageRulesDir,
      userRulesDir,
    },
    getLeadContext: () => {
      const store = execStorage.getStore()
      return { conversationId: store?.parentSessionId ?? null }
    },
    onSessionBound: async (boundInfo) => {
      if (boundInfo?.sessionKey) {
        managedSessionKeys.add(boundInfo.sessionKey)
        if (boundInfo.attemptId) {
          activeAttemptBySessionKey.set(boundInfo.sessionKey, boundInfo.attemptId)
          if (boundInfo.mode === "managed" && boundInfo.projectRoot && boundInfo.taskId) {
            await recordHostAttemptBinding(boundInfo.projectRoot, boundInfo.taskId, boundInfo.sessionKey, boundInfo.attemptId)
            messageGuard.bind(boundInfo)
          }
        }
      }
      if (typeof deps.onSessionBound === "function") {
        return deps.onSessionBound(boundInfo)
      }
    },
    onSessionRevoked: async (revoked) => {
      if (!revoked?.sessionKey) return
      messageGuard.forget(revoked.sessionKey, revoked.attemptId)
      if (!revoked.isFollowup) {
        managedSessionKeys.delete(revoked.sessionKey)
      }
      if (!revoked.attemptId || activeAttemptBySessionKey.get(revoked.sessionKey) === revoked.attemptId) {
        activeAttemptBySessionKey.delete(revoked.sessionKey)
      }
      if (revoked.projectRoot && revoked.taskId) {
        await clearHostAttemptBinding(revoked.projectRoot, revoked.taskId, revoked.sessionKey, revoked.attemptId ?? null).catch(() => {})
      }
    },
    onWakeLead: async (event) => {
      if (
        event?.event === "twr-attempt-settled" &&
        event?.settlement?.unobserved !== true &&
        event.sessionKey
      ) {
        messageGuard.forget(event.sessionKey, event.attemptId)
        if (!event.attemptId || activeAttemptBySessionKey.get(event.sessionKey) === event.attemptId) {
          activeAttemptBySessionKey.delete(event.sessionKey)
        }
        if (event.projectRoot && event.taskId) {
          await clearHostAttemptBinding(event.projectRoot, event.taskId, event.sessionKey, event.attemptId ?? null)
        }
      }
      if (typeof deps.onWakeLead === "function") {
        return deps.onWakeLead(event)
      }
    },
    onProgress: deps.onProgress ?? null,
    logger,
  })

  const runtimeTools = createRuntimeTools({
    orchestrator,
    inspectWorkspaceDirty: deps.inspectWorkspaceDirty ?? null,
  })
  orchestrator.attachRuntime(runtimeTools)

  for (const def of runtimeTools.definitions) {
    const toolImpl = {
      name: def.name,
      description: def.description,
      parameters: def.inputSchema,
      timeoutMs: 120_000,
      async execute(params = {}, exec = {}) {
        const inputArgs = params && typeof params === "object" && !Array.isArray(params) ? { ...params } : {}
        const execCwd = resolveExecCwd(exec, optional("workingDirectory"))
        if (!inputArgs.projectRoot && TOOLS_REQUIRING_PROJECT_ROOT.has(def.name) && execCwd) {
          inputArgs.projectRoot = execCwd
        }

        const agentId = typeof exec?.agent?.id === "string" ? exec.agent.id.trim() : ""
        if (agentId && exec?.agent) {
          parentAgentBySessionId.set(agentId, exec.agent)
        }
        const callerSessionKey = agentId ? `dsh:${agentId}` : ""
        const isMember =
          Boolean(exec?.agent?.session?.header?.parentSession) ||
          (callerSessionKey ? managedSessionKeys.has(callerSessionKey) : false)

        const callerContext = {
          isMember,
          ...(callerSessionKey ? { callerSessionKey } : {}),
        }

        const invokeScope = {
          parentAgent: exec?.agent ?? null,
          parentSessionId: agentId || null,
          signal: exec?.signal ?? null,
        }

        try {
          if (def.name === "tw-submit") {
            let frozenAttemptId = callerSessionKey ? (activeAttemptBySessionKey.get(callerSessionKey) ?? null) : null
            if (!frozenAttemptId && callerSessionKey && typeof inputArgs.projectRoot === "string" && typeof inputArgs.taskId === "string") {
              frozenAttemptId = await readHostAttemptBinding(inputArgs.projectRoot, inputArgs.taskId, callerSessionKey)
            }
            if (callerSessionKey && typeof inputArgs.projectRoot === "string" && typeof inputArgs.taskId === "string") {
              const boundAttemptId = await resolveBoundAttemptForSession(
                inputArgs.projectRoot,
                inputArgs.taskId,
                callerSessionKey,
                { expectedAttemptId: frozenAttemptId },
              )
              if (boundAttemptId) {
                callerContext.boundAttemptId = boundAttemptId
              }
            }
          }

          const result = await execStorage.run(invokeScope, () => runtimeTools.executeTool(def.name, inputArgs, callerContext))
          if (def.name === "tw-submit" && result?.ok === true) {
            messageGuard.forget(callerSessionKey, callerContext.boundAttemptId)
          }
          return result
        } catch (err) {
          return normalizeStructuredError(err)
        }
      },
      output: {
        schema: TOOL_OUTPUT_SCHEMA,
        render: (_params, result) => pickToolResultOutput(result),
      },
    }

    try {
      const disposeTool = ctx.tools.register(toolImpl)
      if (typeof disposeTool === "function") disposers.push(disposeTool)
    } catch (err) {
      for (const fn of disposers.reverse()) {
        if (typeof fn === "function") {
          try { fn() } catch {}
        }
      }
      try { orchestrator.close() } catch {}
      throw err
    }
  }

  try {
    if (typeof ctx?.on === "function") {
      const offSessionEvent = ctx.on("session/event", (session, event) => {
        dshLocalRunner.observeSessionEvent(session, event)
        messageGuard.observe(session, event)
      })
      if (typeof offSessionEvent === "function") disposers.push(offSessionEvent)
      const offAgentStatus = ctx.on("agent/status", (payload) => {
        dshLocalRunner.observeAgentStatus(payload)
      })
      if (typeof offAgentStatus === "function") disposers.push(offAgentStatus)
    }
  } catch (err) {
    logger?.warn?.(`team-work-dsh: session/event 监听未启用：${String(err?.message ?? err)}`)
  }

  try {
    if (typeof ctx?.on === "function") {
      const offToolsExecute = ctx.on("tools/execute", messageGuard.execute)
      if (typeof offToolsExecute === "function") disposers.push(offToolsExecute)
    }
  } catch (err) {
    logger?.warn?.(`team-work-dsh: 成员消息守卫未启用：${String(err?.message ?? err)}`)
  }

  try {
    const disposeSkill = await (deps.registerSkill ?? registerDshSkill)(ctx, { logger })
    if (typeof disposeSkill === "function") disposers.push(disposeSkill)
  } catch (err) {
    logger?.warn?.(`team-work-dsh: 内置 skill 注册未启用：${String(err?.message ?? err)}`)
  }

  try {
    const systemPrompt = optional("systemPrompt")
    if (typeof systemPrompt?.section === "function") {
      disposers.push(systemPrompt.section(renderDshSystemPromptSection()))
    }
  } catch (err) {
    logger?.warn?.(`team-work-dsh: 系统指引未启用：${String(err?.message ?? err)}`)
  }

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const fn of disposers.reverse()) {
      if (typeof fn === "function") {
        try {
          fn()
        } catch (err) {
          logger?.warn?.(`team-work-dsh: 释放资源失败：${String(err?.message ?? err)}`)
        }
      }
    }
    try {
      orchestrator.close()
    } catch {}
  }
}
