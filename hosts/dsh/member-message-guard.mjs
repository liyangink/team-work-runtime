import { isInFlightState } from "../../runtime/board.mjs"

const DEFERRED_CODE = "TWR_MEMBER_MESSAGE_DEFERRED"
const MESSAGE = `${DEFERRED_CODE}：本次未投递。非阻塞、非答询无需中途播报；确有阻塞或需答询，可在后续 Step 重发。`

const hasText = (value) => typeof value === "string" && value.trim().length > 0
const isPosition = (value) => Number.isSafeInteger(value) && value >= 0

function isCurrentUnsubmitted(task, { attemptId, sessionKey }) {
  const attempt = task?.attempts?.[attemptId]
  if (attempt?.attemptId !== attemptId || attempt.sessionKey !== sessionKey ||
      attempt.submittedDigest || attempt.identityInvalidated || !isInFlightState(attempt.transportState)) return false

  if (attempt.role === "owner") {
    const unit = task.units?.[attempt.unitId]
    return unit?.currentAttemptId === attemptId && unit.status !== "cancelled"
  }
  if (attempt.role !== "reviewer" && attempt.role !== "expert") return false
  const review = task.reviews?.[attempt.reviewId]
  const seat = review?.seats?.find((row) => row?.seatId === attempt.seatId && row.attemptId === attemptId)
  return !review?.resolved && seat?.status === "running" && seat.sessionKey === sessionKey && !seat.invalidatedReason
}

/** 仅依据已确认派单和公开会话事件软延迟消息；不缓存正文，不代发。 */
export function createMemberMessageGuard({ resolveName, readTask, getActiveAttemptId }) {
  const bindings = new Map()
  let disposed = false

  function bind(info) {
    if (disposed || info?.mode !== "managed") return
    const { hostSessionId, sessionKey, attemptId, projectRoot, taskId, leadConversationId } = info
    if (![hostSessionId, attemptId, projectRoot, taskId, leadConversationId].every(hasText) ||
        sessionKey !== `dsh:${hostSessionId}` || hostSessionId === leadConversationId) return
    const previous = bindings.get(sessionKey)
    if (previous?.attemptId === attemptId && previous.projectRoot === projectRoot && previous.taskId === taskId) return
    bindings.set(sessionKey, {
      sessionKey, attemptId, projectRoot, taskId, leadConversationId, position: null, hint: null, released: null,
    })
  }

  function forget(sessionKey, attemptId) {
    // 回调可能迟到；清理只针对原轮，绝不影响续派后的绑定。
    if (attemptId && bindings.get(sessionKey)?.attemptId === attemptId) bindings.delete(sessionKey)
  }

  function observe(session, event) {
    const binding = bindings.get(`dsh:${session?.id}`)
    if (!binding) return
    const { turn, step } = event?.data ?? {}
    if (!isPosition(turn)) return
    const current = binding.position
    if (current && turn < current.turn) return

    if (event.type === "turn/end") {
      binding.position = { turn, ended: true }
      binding.hint = null
      binding.released = null
    } else if (isPosition(step)) {
      if (event.type === "step/end" && current?.turn === turn && current.step === step) {
        current.open = false
      } else if (event.type === "step/start" &&
                 (!current || turn > current.turn || (!current.ended && step > current.step))) {
        // 保留已结束位置作水位，避免旧事件重开 Step；跨 turn 清空提示与放行水位，同 turn 更晚 Step 保留 hint。
        if (current?.turn !== turn) {
          binding.hint = null
          binding.released = null
        }
        binding.position = { turn, step, open: true }
      }
    }
  }

  async function shouldDefer(exec) {
    if (exec?.name !== "send_message" || exec.signal?.aborted) return false
    const { agent, arguments: args } = exec
    if (!hasText(agent?.id) || !hasText(args?.agent) || typeof args?.message !== "string") return false
    const sessionKey = `dsh:${agent.id}`
    const binding = bindings.get(sessionKey)
    const position = binding?.position
    if (!position?.open || getActiveAttemptId(sessionKey) !== binding.attemptId) return false
    const parent = agent.session?.header?.parentSession
    if (parent && parent !== binding.leadConversationId) return false

    const recipient = await resolveName(agent, args.agent, exec.signal)
    if (recipient !== binding.leadConversationId) return false
    const task = await readTask(binding.projectRoot, binding.taskId)
    if (!isCurrentUnsubmitted(task, binding)) return false

    // 所有异步工作结束后重核绑定和位置；检查与消费确认之间不能再让出执行权。
    if (exec.signal?.aborted || getActiveAttemptId(sessionKey) !== binding.attemptId ||
        bindings.get(sessionKey) !== binding || binding.position !== position || !position.open) return false
    if (binding.hint?.turn === position.turn) {
      if (position.step <= binding.hint.step) return true
      binding.hint = null
      binding.released = { turn: position.turn, step: position.step }
      return false
    }
    if (binding.released?.turn === position.turn && position.step <= binding.released.step) return true
    binding.hint = { turn: position.turn, step: position.step }
    return true
  }

  async function execute(exec, next) {
    try {
      if (await shouldDefer(exec)) {
        return {
          isError: true,
          error: { message: MESSAGE, info: { name: "MemberMessageDeferred", code: DEFERRED_CODE } },
          content: [{ type: "text", text: MESSAGE }],
        }
      }
    } catch {
      // 缺少守卫证据时交回宿主；下游异常不属于此处的容错范围。
    }
    return next()
  }

  function dispose() {
    disposed = true
    bindings.clear()
  }

  return { bind, forget, observe, execute, dispose }
}
