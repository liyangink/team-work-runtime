import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { COMMAND_SPECS } from "./contract.mjs"

export const DEFAULT_PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url))
export const COMMAND_GROUPS = Object.freeze(["lifecycle", "member-review", "recovery-ops"])
export const HELP_GROUPS = Object.freeze([...COMMAND_GROUPS, "topics", "native"])
const record = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v))
const string = (v) => typeof v === "string" && Boolean(v.trim())
const strings = (v) => Array.isArray(v) && v.every(string)
const stringMap = (v) => record(v) && Object.values(v).every(string)
const keysAre = (obj, keys) => record(obj) && Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k))
const example = (v) => record(v) && string(v.id) && Array.isArray(v.args) && v.args.every((arg) => typeof arg === "string") && strings(v.preconditions) && (v.bind === undefined || stringMap(v.bind))

// 静态文件仅负责短文案；语法、类型和互斥仍来自实际 parser。
function groupProblem(group,data){
  if(!record(data)||!record(data.fixes))return "缺 fixes 对象"
  for(const entries of Object.values(data.fixes))if(!Array.isArray(entries)||entries.some(e=>!record(e)||!record(e.when)||!string(e.fix)))return "fixes 形状错误"
  if(COMMAND_GROUPS.includes(group)){
    const names=Object.keys(COMMAND_SPECS).filter(n=>COMMAND_SPECS[n].group===group)
    if(!keysAre(data.commands,names))return "命令资源与实际规格不一致"
    for(const name of names){const d=data.commands[name];if(!record(d)||!string(d.summary)||!strings(d.notes)||!Array.isArray(d.examples)||!d.examples.every(example))return "命令资源形状错误："+name}
  }else if(group==="topics"){if(!record(data.topics?.["tw-dispatch"])||!strings(data.topics["tw-dispatch"].notes))return "派发帮助缺失"}
  else for(const name of ["system","tw","tw-dispatch"])if(!string(data[name]?.description)||name!=="system"&&(!stringMap(data[name]?.parameterDescriptions)||!stringMap(data[name]?.outputDescriptions)))return "原生说明缺失："+name
  return null
}

export function loadHelpGroup(group, { packageRoot = DEFAULT_PACKAGE_ROOT, readStaticFn = readFileSync } = {}) {
  if (!HELP_GROUPS.includes(group)) throw new TypeError("未知静态帮助组")
  const source = path.join(packageRoot, "runtime-v3", "help", group + ".json")
  try {
    const data = JSON.parse(readStaticFn(source, "utf8"))
    const problem = groupProblem(group, data)
    if (problem) throw Object.assign(new Error(problem), { code: "HELP_RESOURCE_INVALID" })
    return { data, complete: true, diagnostics: [] }
  } catch (error) {
    return { data: null, complete: false, diagnostics: [{ layer: "package", path: source, operation: "loadHelpGroup", code: error.code ?? "HELP_RESOURCE_INVALID", degraded: "unavailable", message: "静态帮助组 " + group + " 不可用" + (error.code === "HELP_RESOURCE_INVALID" ? "：" + error.message : ""), fix: "核对当前根包帮助资源的完整性；合法业务调用仍可使用。" }] }
  }
}

// 中间波次缺组不妨碍业务；特别保留固定系统段的角色、确认和待答底线。
const nativeFallback = {
  "system": {
    "description": "Lead 开单、计划、决定、正式派发；成员只在租约内工作并 deliver/review。按实际获准合同、真实原卡原序号；待答静止、不能代答。普通助手用 subagent，成员仅 junior 只读且不得继续委派。争议先停。缺档查 tw models，不猜。当前 lease/1，旧规则接口按 tw help 解释。卡用已注入规则，不另调 clarity、不猜规则路径；DSH 正式派发只用 tw-dispatch。查材料只读指定业务文件及公开回执，不扫任务根、任务内部或宿主 profile；仅有旧摘要就比较，不另搜正文。"
  },
  "tw": {
    "description": "CLI 参数数组直传；status <task>/gate <task> 只读；Lead open/plan/decide，成员 deliver/review。例 {\"args\":[\"help\",\"plan\"]}。dispatch-plan/--emit-delivery 仅终端，DSH 只用 tw-dispatch 正式派发。旧报告先 status <task> 取实际 reportId@ver，再 status <task> --report <reportId@ver>；旧快照用 restore --task <task> --path <文件> --list 只读。",
    "parameterDescriptions": {
      "args": "每个参数和值单独一项，JSON 是一个字符串。"
    },
    "outputDescriptions": {
      "ok": "调用结果",
      "receipt": "实际提交或停止状态"
    }
  },
  "tw-dispatch": {
    "description": "open、plan 后先调 tw-dispatch({task}) 签意图卡或取 ready，绝不口头代卡。复用真实 ready，按 slot 写 brief；无 ready 取 needs-brief。待答停止。wait-children / wait-prior-turn（WAIT_MEMBER）：立即向用户一句话简报并结束本轮，等待成员完成通知；禁止继续轮询 tw status、list_agents、用 send_message 催促或重复派发。同轮仅收单或无报告的 finished/settled/inactive 通知也直接输出最终答复并停轮，不再调用工具；有真实新报告才另轮核验。",
    "parameterDescriptions": {
      "task": "任务名",
      "ready": "当前实际 ready.ref",
      "brief": "slot→业务 brief，每段一次",
      "note": "可选展示标签"
    },
    "outputDescriptions": {
      "nextAction": "needs-brief / wait-children / wait-prior-turn / recover / complete；WAIT_MEMBER 结束本轮等成员完成通知",
      "pendingDecisions": "真实待用户答复卡",
      "dispatched": "已投递逐项回执",
      "ready": "当前就绪事实"
    }
  }
}
export function nativeDescription(name, options) {
  if (!Object.hasOwn(nativeFallback, name)) throw new TypeError("未知原生说明名称")
  const fallback = nativeFallback[name]
  const current = loadHelpGroup("native", options).data?.[name]
  return { description: current?.description ?? fallback.description, parameterDescriptions: { ...fallback.parameterDescriptions, ...current?.parameterDescriptions }, outputDescriptions: { ...current?.outputDescriptions } }
}
