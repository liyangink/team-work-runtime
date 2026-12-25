#!/usr/bin/env node
import { isInFlightState } from "../../../runtime/review-policy.mjs"
import { readTask } from "../../../runtime/store.mjs"
import { createMemberRegistry } from "../member-registry.mjs"

const STDIN_TIMEOUT_MS = 3500
const ALLOW = { decision: "allow" }
const REQUIRE_SUBMISSION = {
  decision: "continue",
  reason: "检测到当前受管任务尚未调用 tw-submit 交卷。请立即调用 tw-submit 提交最终交付或审查结论后再结束本轮；若任务受阻无法完成，请通过 tw-submit 提交 blocked 结论说明原因。",
}
// 宿主可能提前关闭管道，不因响应无法送达而让 Hook 异常退出。
process.stdout.on("error", () => {})

function readStdin(stdin = process.stdin) {
  return new Promise((resolve) => {
    const chunks = []
    const finish = (text) => {
      clearTimeout(timer)
      stdin.off("data", onData)
      stdin.off("end", onEnd)
      stdin.off("close", onEnd)
      stdin.off("error", onError)
      resolve(text)
    }
    const onData = (chunk) => chunks.push(chunk)
    const onEnd = () => finish(Buffer.concat(chunks).toString("utf8"))
    const onError = () => finish("")
    const timer = setTimeout(() => {
      finish("")
      stdin.destroy()
    }, STDIN_TIMEOUT_MS)
    stdin.on("data", onData)
    stdin.once("end", onEnd)
    stdin.once("close", onEnd)
    stdin.once("error", onError)
  })
}

function nonEmptyString(value) {
  return typeof value === "string" && Boolean(value.trim())
}

async function decideStop(payload) {
  const { conversationId, fullyIdle, terminationReason, continuationActive, stepIdx } = payload ?? {}
  if (!nonEmptyString(conversationId) || typeof fullyIdle !== "boolean") return ALLOW

  const registry = createMemberRegistry()
  const member = await registry.lookupMemberByConvId(conversationId)
  if (!member || member.active === false) return ALLOW

  const { mode, projectRoot, taskId, attemptId, turnSeq } = member
  await registry.recordStopState(conversationId, {
    fullyIdle,
    stepIdx: Number.isFinite(stepIdx) ? stepIdx : null,
    terminationReason: typeof terminationReason === "string" ? terminationReason : "",
    attemptId: attemptId ?? null,
    turnSeq: turnSeq ?? null,
    updatedAtMs: Date.now(),
  }).catch(() => {})

  // 后台未结束时交回宿主等待自动唤醒；宿主已在拉回轮中则不再重复拉回。
  if (!fullyIdle || mode !== "managed" || terminationReason !== "NO_TOOL_CALL" || continuationActive === true) return ALLOW
  if (![projectRoot, taskId, attemptId].every(nonEmptyString)) return ALLOW

  const { task } = await readTask(projectRoot, taskId)
  const attempts = task?.attempts
  if (!attempts || !Object.hasOwn(attempts, attemptId)) return ALLOW
  const attempt = attempts[attemptId]
  if (!attempt || typeof attempt !== "object" || Array.isArray(attempt)) return ALLOW
  if (attempt.submittedDigest || !isInFlightState(attempt.transportState)) return ALLOW
  return REQUIRE_SUBMISSION
}

// Stop 的 protojson 响应只允许 decision，以及 continue 时的 reason。
let output = ALLOW
try {
  output = await decideStop(JSON.parse(await readStdin()))
} catch {
  // 输入、身份登记或任务快照不可读时，不能阻止宿主结束本轮。
}
process.stdout.write(JSON.stringify(output) + "\n")
