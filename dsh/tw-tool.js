// tw-tool.js — tw 原生工具：args 透传 CLI（CLI 即接口 P4：单层契约，无第二层 schema）。
// 工作目录只来自当前调用会话的 cwd，避免插件配置跨项目影响任务目录。
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { classifyHelpQuery, isStrictReadOnlyHelpArgs, parseCommand } from "../runtime-v3/help/parse.mjs"
import { nativeDescription } from "../runtime-v3/help/content.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"
import { hostCaller, withHostInvocation } from "../runtime-v3/domain/caller-context.mjs"
import { tw } from "../runtime-v3/cli.mjs"

const failure = (code, message) => renderFailure({ surface: "tw", code, message })

const TW_EXECUTABLE = fileURLToPath(new URL("../bin/tw.mjs", import.meta.url))

export function resolveTwExecutable() {
  return TW_EXECUTABLE
}

export function resolveChildCwd(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return typeof cwd === "string" && cwd ? cwd : null
}

const TW_TIMEOUT_MS = 120000

export function runTw(executable, args, cwd, snapshot, timeoutMs = TW_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const env = { ...process.env }
    if (snapshot === undefined || snapshot === null) {
      delete env.TW_DSH_CONFIG
    } else {
      env.TW_DSH_CONFIG = JSON.stringify(snapshot)
    }
    const child = spawn(process.execPath, [executable, ...args], { cwd, env })
    let done = false
    const outChunks = []
    const errChunks = []
    const timer = setTimeout(() => {
      if (done) return
      done = true
      child.kill("SIGKILL")
      resolve(failure("TW_TIMEOUT", "tw 命令超时（" + timeoutMs + "ms）被终止"))
    }, timeoutMs)
    child.stdout.on("data", (chunk) => { outChunks.push(chunk) })
    child.stderr.on("data", (chunk) => { errChunks.push(chunk) })
    child.on("close", () => {
      if (done) return
      done = true
      clearTimeout(timer)
      // 管道可能从 UTF-8 字符中间切块，合并同一流的字节后再解码。
      const text = (Buffer.concat(outChunks).toString("utf8") || Buffer.concat(errChunks).toString("utf8")).trim()
      let card = null
      try { card = JSON.parse(text) } catch { card = failure("TW_OUTPUT_UNPARSEABLE", "CLI 输出不是有效 JSON（长度 " + text.length + " 字符）；不能据此确定操作未提交。") }
      resolve(card)
    })
    child.on("error", (error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(failure("TW_SPAWN_FAILED", "无法启动 CLI：" + (error?.code ?? "未知启动错误")))
    })
  })
}

export function twToolDefinition(deps = {}) {
  const content = nativeDescription("tw")
  return {
    name: "tw",
    timeoutMs: TW_TIMEOUT_MS,
    description: content.description,
    parameters: {
      type: "object",
      properties: {
        args: { type: "array", items: { type: "string" }, description: content.parameterDescriptions.args },
      },
      required: ["args"],
    },
    async execute(params, exec) {
      const args = Array.isArray(params?.args) ? params.args.map(String) : []
      const strictHelp = isStrictReadOnlyHelpArgs(args)
      let snapshot
      try { snapshot = (deps.configSnapshot ?? (() => ({ tiers: {}, entryId: "team-work-dsh", profile: "unresolved" })))() } catch (error) {
        if (!strictHelp) {
          return failure("TW_DSH_CONFIG_UNRESOLVED", "配置快照读取失败；核对当前配置来源。")
        }
        snapshot = undefined
      }
      const cwd = resolveChildCwd(exec)
      if (!cwd) {
        return failure("TW_CWD_UNRESOLVED", "无法确定当前子会话的工作目录；请在已打开项目的 DSH 会话中重试。")
      }
      const caller=hostCaller(exec)
      if(!caller&&exec?.agent?.session?.header?.parentSession&&!strictHelp&&!(["deliver","review","status","gate","models"].includes(parseCommand(args,{allowGlobal:false}).command)))return failure("AUTH_ACTOR_INVALID","成员实际调用绑定不可核验；保留 Human 本人确认，不能通过未绑定调用代表用户操作。")
      let result
      try { result=await (deps.runTw?deps.runTw(resolveTwExecutable(),args,cwd,snapshot):caller?withHostInvocation(caller,snapshot,()=>tw(args,{projectRoot:cwd})):runTw(resolveTwExecutable(),args,cwd,snapshot)) }
      catch(error){result=renderFailure({surface:"tw",command:args[0],code:error?.code??"RUNTIME_ERROR",message:String(error?.message??error)})}
      if (!strictHelp && classifyHelpQuery(args).kind === "none") {
        deps.memberGuard?.noteReport(exec, cwd, args, result)
      }
      return result?.ok === false && !result.fix ? renderFailure({ ...result, surface: "tw" }) : result
    },
    output: {
      schema: { type: "object" },
      render: (_params, card) => [{ type: "text", text: JSON.stringify(card, null, 2) }],
    },
  }
}
