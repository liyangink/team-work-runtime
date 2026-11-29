// tw-tool.js — tw 原生工具：args 透传 CLI（CLI 即接口 P4：单层契约，无第二层 schema）。
// 工作目录只来自当前调用会话的 cwd，避免插件配置跨项目影响任务目录。
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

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
    const child = spawn(process.execPath, [executable, ...args], { cwd, env: { ...process.env, TW_DSH_CONFIG: JSON.stringify(snapshot) } })
    let done = false
    const outChunks = []
    const errChunks = []
    const timer = setTimeout(() => {
      if (done) return
      done = true
      child.kill("SIGKILL")
      resolve({ ok: false, code: "TW_TIMEOUT", message: "tw 命令超时（" + timeoutMs + "ms）被终止" })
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
      try { card = JSON.parse(text) } catch { card = { ok: false, code: "TW_OUTPUT_UNPARSEABLE", message: text.slice(0, 400) } }
      resolve(card)
    })
    child.on("error", (error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ ok: false, code: "TW_SPAWN_FAILED", message: String(error?.message ?? error) })
    })
  })
}

export function twToolDefinition(deps = {}) {
  return {
    name: "tw",
    timeoutMs: TW_TIMEOUT_MS,
    description: 'team-work CLI：args 原样透传，返回 JSON 卡片；成员用 deliver/review 登记结果。新式意图、刷新、恢复卡按 kind、factsVersion: 1（旧意图、刷新/恢复）或 factsVersion: 2（新意图）、facts 识别，Lead 在普通消息中重排完整事实、前置条件和实际 choices，原值作为字面数据，原序号与后果不变，原始需求、有关真实补充及实际答复后置；新语义明确区分必达、豁免与明确禁止（豁免不推禁令）；按实际展示且被答复的卡 ID 与原序号提交 decide。历史卡仅在原事实可核验时按旧格式呈现；结构缺损、版本未知或答复指向不明时暂停。刷新只登记待审基线，不代替评审。技术裁决仅按用户授权设置 --expert-review/--expert-stage（人工门返工用 --user-direction.amend），不改变独立评审和人工门。运行 tw help 查看命令与恢复指引。',
    parameters: {
      type: "object",
      properties: {
        args: { type: "array", items: { type: "string" }, description: "CLI 参数数组" },
      },
      required: ["args"],
    },
    async execute(params, exec) {
      let snapshot
      try { snapshot = (deps.configSnapshot ?? (() => ({ tiers: {}, entryId: "team-work-dsh", profile: "unresolved" })))() } catch (error) {
        return { ok: false, code: "TW_DSH_CONFIG_UNRESOLVED", message: "配置快照读取失败：" + String(error?.message ?? error) }
      }
      const cwd = resolveChildCwd(exec)
      if (!cwd) {
        return {
          ok: false,
          code: "TW_CWD_UNRESOLVED",
          message: "无法确定当前子会话的工作目录；请在已打开项目的 DSH 会话中重试。",
        }
      }
      const args = Array.isArray(params?.args) ? params.args.map(String) : []
      const result = await (deps.runTw ?? runTw)(resolveTwExecutable(), args, cwd, snapshot)
      deps.memberGuard?.noteReport(exec, cwd, args, result)
      return result
    },
    output: {
      schema: { type: "object" },
      render: (_params, card) => [{ type: "text", text: JSON.stringify(card, null, 2) }],
    },
  }
}
