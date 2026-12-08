// tw-tool.js — tw 原生工具：args 透传 CLI（CLI 即接口 P4：单层契约，无第二层 schema）。
// 工作目录只来自当前调用会话的 cwd，避免插件配置跨项目影响任务目录。
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { classifyHelpQuery, isStrictReadOnlyHelpArgs, parseCommand } from "../runtime-v3/help/parse.mjs"
import { nativeDescription } from "../runtime-v3/help/content.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"
import { hostCaller, withHostInvocation } from "../runtime-v3/domain/caller-context.mjs"
import { nativeParameters,nativeInputIssues } from "../runtime-v3/help/contract.mjs"
import { project,publicJson,render,PUBLIC_OUTPUT_SCHEMA } from "../runtime-v3/shell/public-view.mjs"
import { tw } from "../runtime-v3/cli.mjs"

const failure = (code, message,issues,effect="not-applied") => project(renderFailure({ surface: "tw", code, message,issues,effect }),{surface:"tw"})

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
      resolve(failure("TW_TIMEOUT", "tw 命令超时（" + timeoutMs + "ms）被终止",undefined,"unknown"))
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
      try { card = JSON.parse(text) } catch { card = failure("TW_OUTPUT_UNPARSEABLE", "CLI 输出不是有效 JSON（长度 " + text.length + " 字符）；不能据此确定操作未提交。",undefined,"unknown") }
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
    parameters:nativeParameters('tw',content.parameterDescriptions),
    async execute(params, exec) {
      const issues=nativeInputIssues('tw',params);if(issues.length)return failure('USAGE','原生 tw 参数不合法。',issues)
      const args=params.args,strictHelp=isStrictReadOnlyHelpArgs(args),parsed=parseCommand(args,{allowGlobal:false})
      const caller=hostCaller(exec),cwd=resolveChildCwd(exec)
      if(!cwd&&!strictHelp)return failure('TW_CWD_UNRESOLVED','无法核实当前会话的项目根。')
      const readOnly=parsed.kind==='help'||['status','gate','models','migrate','rules'].includes(parsed.command)||parsed.command==='restore'&&!parsed.flags?.confirm||parsed.command==='archive'&&!parsed.flags?.confirm||parsed.command==='roles'&&!parsed.values?.set&&!parsed.values?.clear&&!parsed.flags?.resolve
      if(!caller&&!strictHelp&&!readOnly&&parsed.kind!=='error')return failure('AUTH_ACTOR_INVALID','原生调用身份不可核验；不执行写入。')
      if(parsed.kind==='command'&&['dispatch-plan','dispatch-abort'].includes(parsed.command))return failure('AUTH_ACTOR_INVALID','推进及自动结清属于私有 tw-dispatch；普通原生 tw 不开放业务写入口。')
      let snapshot
      try{snapshot=(deps.configSnapshot??(()=>({tiers:{},entryId:'team-work-dsh',profile:'unresolved'})))()}catch{if(!strictHelp)return failure('TW_DSH_CONFIG_UNRESOLVED','配置快照读取失败；核对当前配置来源。')}
      let result
      try{result=await withHostInvocation(caller,snapshot,()=>deps.runTw?deps.runTw(resolveTwExecutable(),args,cwd,snapshot):tw(args,{projectRoot:cwd??fileURLToPath(new URL('..',import.meta.url))}))}
      catch(error){result=failure(error?.code??'RUNTIME_ERROR',String(error?.message??error),undefined,'unknown')}
      if(!strictHelp&&classifyHelpQuery(args).kind==='none')deps.memberGuard?.noteReport(exec,cwd,args,result)
      return parsed.kind==='help'?publicJson(result):project(result,{command:parsed.command,surface:"tw"})
    },
    output: {
      schema: PUBLIC_OUTPUT_SCHEMA,
      render: (_params, card) => [{ type: "text", text: render(card) }],
    },
  }
}
