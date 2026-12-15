#!/usr/bin/env node
// PreToolUse Hook（v4）：
// 1. 缺失 conversationId 时轻量放行并跳过写映射/写绑定（避免误伤无 Hook 上下文客户端）；
// 2. 基于 member-convs.json 对已查明受控执行成员实行 Fail-Closed 白名单拦截（仅放行 tw-submit 与只读 tw-board）；
// 3. 成员调用 tw-board 不得覆写 Lead 唤醒映射，且 tw-submit 强制冻结成员原始 attemptId（缺 attemptId 仍 deny）；
// 4. 读表或写绑定偶发异常时 Fail-Open 放行，为 Lead 写/控制与成员交卷写入 direct-call-bind.json 供 MCP Server 消费。
import path from "node:path"

import { writeConversationId } from "../conv-map.mjs"
import { createMemberRegistry } from "../member-registry.mjs"

const STDIN_TIMEOUT_MS = 3500

process.stdout.on("error", () => {})

const CANONICAL_TOOLS = [
  "tw-board",
  "tw-unit",
  "tw-dispatch",
  "tw-submit",
  "agent-dispatch",
  "agent-status",
  "tw-config-open",
  "tw-app-config",
]

const GUARDED_TOOLS = new Set(CANONICAL_TOOLS)
const MEMBER_ALLOWED_TOOLS = new Set(["tw-submit", "tw-board"])
const CALL_BIND_TOOLS = new Set([
  "tw-submit",
  "tw-unit",
  "tw-dispatch",
  "agent-dispatch",
  "agent-status",
  "tw-app-config",
])
const LEAD_MAP_TOOLS = new Set(["tw-dispatch", "tw-unit", "tw-board"])

function readAllStdin(timeoutMs = STDIN_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const chunks = []
    let settled = false
    const finish = (text) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      process.stdin.off("data", onData)
      process.stdin.off("end", onEnd)
      process.stdin.off("close", onEnd)
      process.stdin.off("error", onError)
      resolve(text)
    }
    const onData = (chunk) => chunks.push(chunk)
    const onEnd = () => finish(Buffer.concat(chunks).toString("utf8"))
    const onError = () => finish("")
    const timer = setTimeout(() => finish(""), timeoutMs)
    timer.unref?.()

    process.stdin.on("data", onData)
    process.stdin.on("end", onEnd)
    process.stdin.on("close", onEnd)
    process.stdin.on("error", onError)
  })
}

function parseMaybeJson(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (!trimmed) return null
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
    } catch {}
  }
  return null
}

function parseMaybeQuotedString(value) {
  if (typeof value !== "string") return ""
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed === "string") return parsed.trim()
    } catch {}
  }
  return trimmed
}

function normalizeToolName(rawName) {
  if (typeof rawName !== "string") return ""
  const lower = rawName.trim().toLowerCase().replace(/_/g, "-")
  if (!lower) return ""
  for (const canonical of CANONICAL_TOOLS) {
    if (lower === canonical) return canonical
    if (lower.endsWith(`-${canonical}`) || lower.endsWith(`:${canonical}`) || lower.endsWith(`/${canonical}`)) {
      return canonical
    }
  }
  return lower
}

function extractToolInvocation(payload) {
  const outerName = parseMaybeQuotedString(payload?.toolCall?.name)
  const outerArgs = parseMaybeJson(payload?.toolCall?.args) ?? {}

  if (outerName && !/^(?:call_mcp_tool|mcp_tool)$/i.test(outerName)) {
    return { canonicalTool: normalizeToolName(outerName), args: outerArgs }
  }

  if (!outerName || /^(?:call_mcp_tool|mcp_tool)$/i.test(outerName)) {
    const innerName = parseMaybeQuotedString(
      outerArgs.ToolName ?? outerArgs.toolName ?? outerArgs.tool_name ?? outerArgs.name,
    )
    if (!innerName) return null
    const innerArgs =
      parseMaybeJson(outerArgs.Arguments ?? outerArgs.arguments ?? outerArgs.args) ?? outerArgs
    return { canonicalTool: normalizeToolName(innerName), args: innerArgs }
  }

  return null
}

async function checkMemberGuard(registry, conversationId, canonicalTool) {
  let rec = null
  try {
    rec = await registry.lookupMemberByConvId(conversationId)
  } catch {
    return { decision: "allow", isMember: false, memberRecord: null }
  }

  if (!rec) return { decision: "allow", isMember: false, memberRecord: null }

  if (MEMBER_ALLOWED_TOOLS.has(canonicalTool)) {
    if (canonicalTool === "tw-submit" && rec.mode === "managed" && !rec.attemptId) {
      return {
        decision: "deny",
        reason: "成员会话注册记录缺少原始 attemptId，拒绝无绑定交卷。",
      }
    }
    return { decision: "allow", isMember: true, memberRecord: rec }
  }

  return {
    decision: "deny",
    reason: `当前会话属于受控执行成员，禁止调用 ${canonicalTool}；仅允许调用 tw-submit 交卷或只读 tw-board 查看看板。`,
  }
}

async function main() {
  let output = { decision: "allow" }
  try {
    const raw = await readAllStdin()
    if (!raw.trim()) return
    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      return
    }

    const inv = extractToolInvocation(payload)
    if (!inv || !GUARDED_TOOLS.has(inv.canonicalTool)) {
      return
    }

    const conversationId = parseMaybeQuotedString(payload?.conversationId)
    if (!conversationId) {
      return
    }

    const registry = createMemberRegistry({ env: process.env })
    const guardRes = await checkMemberGuard(registry, conversationId, inv.canonicalTool)
    if (guardRes.decision !== "allow") {
      output = guardRes
      return
    }

    if (!guardRes.isMember && LEAD_MAP_TOOLS.has(inv.canonicalTool)) {
      const projectRoot = parseMaybeQuotedString(inv.args?.projectRoot)
      const taskId = parseMaybeQuotedString(inv.args?.taskId)
      if (projectRoot && taskId) {
        await writeConversationId({
          projectRoot: path.resolve(projectRoot),
          taskId,
          conversationId,
        }).catch(() => {})
      }
    }

    if (CALL_BIND_TOOLS.has(inv.canonicalTool)) {
      try {
        await registry.recordCallerBinding(conversationId, inv.canonicalTool, inv.args, {
          ...(inv.canonicalTool === "tw-submit" && guardRes.memberRecord?.attemptId
            ? { attemptId: guardRes.memberRecord.attemptId }
            : {}),
        })
      } catch {
        // 写入调用身份绑定偶发异常时按 Fail-Open 放行，避免误阻断正常调用
      }
    }
  } catch {
    output = { decision: "allow" }
  } finally {
    process.stdout.write(JSON.stringify(output) + "\n")
    process.exitCode = 0
  }
}

await main()
