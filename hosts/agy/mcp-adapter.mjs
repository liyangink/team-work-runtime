import { AgyConvRunner } from "../../transport/runners/agy-conv.mjs"
import { DshAcpRunner } from "../../transport/runners/dsh-acp.mjs"
import { createSidecarRpcClient } from "../../transport/runners/sidecar-client.mjs"
import { createAgyConfigStore } from "./config-store.mjs"
import { readConversationId } from "./conv-map.mjs"
import { createMcpLogger } from "./logger.mjs"
import { createMemberRegistry } from "./member-registry.mjs"
import { createWakeNotifier } from "./notifier.mjs"

/** 仅接受已知宿主前缀或裸 ID；控制字符须在 trim 前拒绝。 */
export function extractHostSessionId(sessionKey) {
  if (typeof sessionKey !== "string" || /[\x00-\x1f\x7f]/.test(sessionKey)) return null
  const id = sessionKey.trim().replace(/^(?:dsh|agy):/i, "").trim()
  return id && !id.includes("..") && !/[:/\\]/.test(id) ? id : null
}

/** 纯内存生成链接，不探测 Sidecar 是否在线。 */
export function buildWatchUrl(sessionKeyOrId) {
  const id = extractHostSessionId(sessionKeyOrId)
  if (!id) return null
  try {
    return `sidecar://team-work-runtime/twr-wakeup/?sessionId=${encodeURIComponent(id)}`
  } catch (err) {
    if (err instanceof URIError) return null // 无法编码的孤立代理码位不是可用的会话 ID。
    throw err
  }
}

function withWatchUrl(record) {
  const watchUrl = buildWatchUrl(record?.sessionKey)
  return watchUrl ? { ...record, watchUrl } : record
}

/** 只复制发生变化的结果与子数组，不改写 Runtime/Orchestrator 返回的对象。 */
export function decorateAgyToolResult({ toolName, toolArgs, result }) {
  if (result?.ok !== true) return result
  const action = typeof toolArgs?.action === "string" ? toolArgs.action.trim() : toolArgs?.action
  if (toolName === "tw-dispatch") {
    if (action === "run") return withWatchUrl(result)
    if (action === "review" && Array.isArray(result.review?.seats)) {
      const seats = result.review.seats.map((seat) => seat?.status === "failed" ? seat : withWatchUrl(seat))
      if (seats.some((seat, i) => seat !== result.review.seats[i])) return { ...result, review: { ...result.review, seats } }
    }
  }
  if (toolName === "agent-dispatch" && action === "followup") return withWatchUrl(result)
  if (toolName === "agent-status" || (toolName === "agent-dispatch" && action === "spawn")) {
    const decorated = toolName === "agent-status" ? withWatchUrl(result) : result
    if (Array.isArray(result.members)) {
      const members = result.members.map(withWatchUrl)
      if (members.some((member, i) => member !== result.members[i])) return { ...decorated, members }
    }
    return decorated
  }
  return result
}

/** 将 AGY 的默认依赖接入通用 MCP Server，显式注入项始终优先。 */
export function createAgyMcpAdapter() {
  return {
    id: "agy",
    defaultPlatform: "agy",
    resolveEnvCallerConvId: (env) => env?.ANTIGRAVITY_CONVERSATION_ID?.trim() || null,
    createRuntimeDeps({ env, injected }) {
      const configStore = injected.configStore ?? createAgyConfigStore({ env })
      const memberRegistry = injected.memberRegistry ?? createMemberRegistry({ env })
      const logger = injected.logger ?? createMcpLogger({ getConfig: () => configStore.getRuntimeSettings() })
      const notifier = injected.notifier ?? createWakeNotifier({ env, logger })
      const sidecarClient = injected.sidecarClient ?? createSidecarRpcClient({ env, logger })
      const runners = injected.runners ?? [
        new DshAcpRunner({ requireTwCli: false, resolveSocketCandidates: () => configStore.resolveSocketCandidates(), logger }),
        new AgyConvRunner({ sidecarClient, stationsPath: () => configStore.configPath, logger }),
      ]
      return { configStore, memberRegistry, logger, notifier, sidecarClient, runners, readLeadConvId: readConversationId }
    },
    instructionsAppendix: "AGY 模式由 Sidecar 在成员结项后主动唤醒当前对话；派发后等待唤醒，不要轮询。返回的 watchUrl 可作为 Markdown 链接展示给用户，点击直达观战面板。",
    decorateToolResult: decorateAgyToolResult,
  }
}
