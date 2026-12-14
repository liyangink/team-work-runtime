import crypto from "node:crypto"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { StringDecoder } from "node:string_decoder"

const DEFAULT_MAX_FRAME_BYTES = 4 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 8000

function resolveHomeDir(env = process.env) {
  const h =
    (typeof env?.HOME === "string" && env.HOME.trim()) ||
    (typeof env?.USERPROFILE === "string" && env.USERPROFILE.trim())
  return h || os.homedir()
}

export function defaultRpcSocketPath(env = process.env) {
  const custom = env?.TWR_RPC_SOCKET?.trim()
  return custom || path.join(resolveHomeDir(env), ".team-work", "agy-rpc.sock")
}

/**
 * 创建面向 twr-wakeup Sidecar agy-rpc.sock 的短连接（一连接一请求 NDJSON）客户端。
 */
export function createSidecarRpcClient({
  socketPath,
  env = process.env,
  defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
  connectFn,
  logger,
} = {}) {
  function resolvePath() {
    return (typeof socketPath === "function" ? socketPath() : socketPath) || defaultRpcSocketPath(env)
  }

  async function request(method, params = {}, { timeoutMs = defaultTimeoutMs, timeoutCode = "RPC_TIMEOUT" } = {}) {
    const reqId = crypto.randomUUID()
    const targetPath = resolvePath()

    let sock
    try {
      sock = typeof connectFn === "function"
        ? await connectFn(targetPath)
        : await new Promise((resolve, reject) => {
            const s = net.createConnection(targetPath)
            const t = setTimeout(() => {
              try { s.destroy() } catch {}
              const err = new Error(`连接 AGY Sidecar RPC Socket 超时：${targetPath}`)
              err.code = "SIDECAR_UNAVAILABLE"
              reject(err)
            }, Math.min(timeoutMs, 2500))
            t.unref?.()
            s.once("connect", () => {
              clearTimeout(t)
              resolve(s)
            })
            s.once("error", (err) => {
              clearTimeout(t)
              const wrapped = new Error(`无法连接 AGY Sidecar RPC Socket (${targetPath})：${String(err?.message ?? err)}`)
              wrapped.code = "SIDECAR_UNAVAILABLE"
              wrapped.cause = err
              reject(wrapped)
            })
          })
    } catch (err) {
      if (!err.code) err.code = "SIDECAR_UNAVAILABLE"
      // 尚未建立连接并写入请求前失败，明确确认远端未启动
      err.confirmedNotStarted = true
      throw err
    }

    return new Promise((resolve, reject) => {
      const decoder = new StringDecoder("utf8")
      let buf = ""
      let bufBytes = 0
      let settled = false

      const finish = (err, result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.off?.("data", onData)
        sock.off?.("end", onEnd)
        sock.off?.("close", onEnd)
        sock.off?.("error", onError)
        try { decoder.end() } catch {}
        try { sock.destroy() } catch {}
        if (err) reject(err)
        else resolve(result)
      }

      const timer = setTimeout(() => {
        const err = new Error(`AGY Sidecar RPC 超时（${timeoutMs}ms）：${method}`)
        err.code = timeoutCode
        logger?.info?.("sidecar-rpc-timeout", { detail: { method, timeoutMs, timeoutCode } })
        finish(err)
      }, timeoutMs)
      timer.unref?.()

      const onData = (chunk) => {
        if (settled) return
        const piece = typeof chunk === "string" ? chunk : decoder.write(chunk)
        buf += piece
        bufBytes += Buffer.byteLength(piece, "utf8")
        if (!buf.includes("\n")) {
          if (bufBytes > maxFrameBytes) {
            const err = new Error(`AGY Sidecar RPC 响应超出 ${maxFrameBytes} 字节上限`)
            err.code = "RPC_FRAME_TOO_LARGE"
            finish(err)
          }
          return
        }
        const nl = buf.indexOf("\n")
        const rawLine = buf.slice(0, nl)
        if (Buffer.byteLength(rawLine, "utf8") > maxFrameBytes) {
          const err = new Error(`AGY Sidecar RPC 响应超出 ${maxFrameBytes} 字节上限`)
          err.code = "RPC_FRAME_TOO_LARGE"
          finish(err)
          return
        }
        const line = rawLine.trim()
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch {
          const err = new Error("AGY Sidecar RPC 返回非合法 JSON")
          err.code = "RPC_INVALID_JSON"
          finish(err)
          return
        }
        if (!parsed?.reqId || parsed.reqId !== reqId) {
          const err = new Error(`AGY Sidecar RPC reqId 缺失或不匹配：${String(parsed?.reqId ?? "missing")}`)
          err.code = "RPC_REQID_MISMATCH"
          finish(err)
          return
        }
        if (parsed?.ok) {
          finish(null, parsed.result)
          return
        }
        const err = new Error(String(parsed?.error?.message ?? "AGY Sidecar RPC 调用失败"))
        err.code = typeof parsed?.error?.code === "string" ? parsed.error.code : "RPC_ERROR"
        finish(err)
      }

      const onEnd = () => {
        if (settled) return
        const err = new Error(`AGY Sidecar RPC 连接提前关闭：${method}`)
        err.code = "RPC_CONNECTION_CLOSED"
        finish(err)
      }

      const onError = (err) => {
        if (settled) return
        const wrapped = new Error(`AGY Sidecar RPC 传输错误：${String(err?.message ?? err)}`)
        wrapped.code = err?.code || "RPC_TRANSPORT_ERROR"
        finish(wrapped)
      }

      sock.on("data", onData)
      sock.on("end", onEnd)
      sock.on("close", onEnd)
      sock.on("error", onError)

      try {
        sock.write(JSON.stringify({ reqId, method, params }) + "\n")
      } catch (err) {
        const wrapped = new Error(`写入 AGY Sidecar RPC 请求失败：${String(err?.message ?? err)}`)
        wrapped.code = "RPC_WRITE_FAILED"
        finish(wrapped)
      }
    })
  }

  return { request, resolvePath }
}
