import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { COMMAND_SPECS, HELP_TOPICS, SHARED_KEYS, DISPATCH_NOTICE_KEYS, DISPATCH_TOPIC_KEYS, DECISION_TOPIC_KEYS } from "./contract.mjs"

export const DEFAULT_PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url))
export const COMMAND_GROUPS = Object.freeze(["lifecycle", "member-review", "recovery-ops"])
export const HELP_GROUPS = Object.freeze([...COMMAND_GROUPS, "topics", "native"])
const record = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v))
const string = (v) => typeof v === "string" && Boolean(v.trim())
const strings = (v) => Array.isArray(v) && v.every(string)
const stringMap = (v) => record(v) && Object.values(v).every(string)
const keysAre = (obj, keys) => record(obj) && Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k))
const example = (v) => record(v) && string(v.id) && Array.isArray(v.args) && v.args.every((arg) => typeof arg === "string") && strings(v.preconditions) && (v.bind === undefined || stringMap(v.bind))

// 波2纯 JSON 合同（路径固定，不接受调用方指定的资源名）：
// 命令组：commands[name]={summary,parameterNotes:{"--flag":文字},branchNotes:文字数组,
//   examples:[{id,args:string[],preconditions:string[],bind?:{占位符:实际夹具取值描述}}],notes:文字数组,seeAlso:文字数组}；
// fixes[code]=[{when:{surface?,command?,rule?,operation?},fix:文字,example?:例ID或同形argv例}]。
// when:{} 是该组的码级兜底；surface 取 cli/tw/tw-dispatch，rule 取实际问题标签（不从 message 猜）。
// member-review 另有 dispatchNotices 五个固定键（文字，不填动态 task/key/路径模板）；
// D-deliver-base-* 为基线续句，D-deliver-call 为调用说明后缀，D-deliver-example 为展示例后缀；
// 真实 task/key、基线清单和 argv 形状由生成器拼接，JSON 文案不能伪造凭证。
// topics：shared[P-*]；overview[H1-1..5]；topics[七个 topic ID]={notes,seeAlso,sections?:{T-dispatch-* 或 K1..10:文字},examples?:CLI例数组,nativeExamples?:[{id,params,preconditions,bind?}] }；
// native：system/tw/tw-dispatch 各 {description,parameterDescriptions,outputDescriptions}；
// 参数名用点路径（如 userDirection.fields、writables[].kind）；output 用 schema 顶层键或 dispatched[].receiptVerified 等。
// topics/native 同样含 fixes；native 不定义类型或运行参数，只放文字。
function groupProblem(group, data) {
  if (!record(data) || !record(data.fixes)) return "缺 fixes 对象"
  for (const [code, entries] of Object.entries(data.fixes)) {
    if (!Array.isArray(entries) || !entries.length || entries.some((entry) => !record(entry) || !stringMap(entry.when) || Object.keys(entry.when).some((key) => !["surface", "command", "rule", "operation"].includes(key)) || !string(entry.fix) || entry.example !== undefined && !string(entry.example) && !example(entry.example))) return "fixes." + code + " 形状不合法"
  }
  if (COMMAND_GROUPS.includes(group)) {
    const names = Object.keys(COMMAND_SPECS).filter((name) => COMMAND_SPECS[name].group === group)
    if (!keysAre(data.commands, names)) return "commands 与规格中的组命令集合不一致"
    for (const name of names) {
      const d = data.commands[name]
      if (!record(d) || !string(d.summary) || !stringMap(d.parameterNotes) || !strings(d.branchNotes) || !Array.isArray(d.examples) || !d.examples.every(example) || !strings(d.notes) || !strings(d.seeAlso)) return "commands." + name + " 形状不合法"
      if (Object.keys(d.parameterNotes).some((flag) => !flag.startsWith("--") || !Object.hasOwn(COMMAND_SPECS[name].flags, flag.slice(2)) || COMMAND_SPECS[name].flags[flag.slice(2)].legacyRejected || COMMAND_SPECS[name].flags[flag.slice(2)].internal)) return "commands." + name + " 存在未知参数文案键"
    }
    if (group === "member-review" && (!keysAre(data.dispatchNotices, DISPATCH_NOTICE_KEYS) || !stringMap(data.dispatchNotices))) return "dispatchNotices 必须含五个固定键"
  } else if (group === "topics") {
    if (!keysAre(data.shared, SHARED_KEYS) || !stringMap(data.shared)) return "shared 与 P-* 共享键不一致"
    if (!keysAre(data.overview, ["H1-1", "H1-2", "H1-3", "H1-4", "H1-5"]) || !stringMap(data.overview)) return "overview 必须含 H1-1..5"
    if (!keysAre(data.topics, Object.keys(HELP_TOPICS))) return "topics 与七个已登记主题不一致"
    for (const [id, topic] of Object.entries(data.topics)) {
      if (!record(topic) || !strings(topic.notes) || !strings(topic.seeAlso) || topic.examples !== undefined && (!Array.isArray(topic.examples) || !topic.examples.every(example))) return "topics." + id + " 形状不合法"
      const sectionKeys = id === "tw-dispatch" ? DISPATCH_TOPIC_KEYS : id === "lead decision" ? DECISION_TOPIC_KEYS : null
      if (sectionKeys && (!keysAre(topic.sections, sectionKeys) || !stringMap(topic.sections))) return "topics." + id + ".sections 键不完整"
      if (topic.nativeExamples !== undefined && (!Array.isArray(topic.nativeExamples) || !topic.nativeExamples.every((e) => record(e) && string(e.id) && record(e.params) && strings(e.preconditions) && (e.bind === undefined || stringMap(e.bind))))) return "topics." + id + ".nativeExamples 形状不合法"
    }
  } else if (group === "native") {
    for (const name of ["system", "tw", "tw-dispatch"]) {
      const d = data[name]
      if (!record(d) || !string(d.description) || name !== "system" && (!stringMap(d.parameterDescriptions) || !stringMap(d.outputDescriptions))) return "native." + name + " 形状不合法"
    }
  }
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
  system: { description: "Lead 开单、拆包、决定及正式推进；成员按派单工作并用 deliver/review 登记，不自行开正式团队。按已授权合同和实际卡行动，按 kind/factsVersion/facts 完整呈现并用实际被答卡 ID/原序号；缺漏或争议先停。awaiting-user 核实呈卡后结束回合，待答本任务不调查、不派发、不轮询、不代答，仅新的相关用户输入恢复。裁决默认按策略，调整按用户明确方向；独立评审与人工门不变，作废不是旧写者停写证明。普通委派用原生 subagent，成员助手限 junior 只读且不再委托。查 tw help、tw help lead decision。" },
  tw: { description: "CLI 参数数组直传，返回 JSON；成员以 accepted 为登记成功。查 tw help，拒绝按 fix 修正。", parameterDescriptions: { args: "CLI 字符串参数数组，每个旗标和值各一项，JSON 作为一个字符串。" } },
  "tw-dispatch": { description: "正式派发或恢复。wait-children 仅证本轮收单；wait-prior-turn 至少一项本轮未送、等旧轮；recover 先核对，不盲目重投。awaiting-user 停止新波；仅实际可核的受托会话接收原待签卡，不自动签发，无法核实由 Human 确认。查 tw help tw-dispatch。", parameterDescriptions: { task: "任务名", note: "可选标签简述", writables: "数组或字面 none；省略/[] 沿用。", "writables[].path": "非空项目内相对路径；目录尾 /。", "writables[].kind": "非空且不含冒号的产物类型。", userDirection: "真实原话与本次明确授权范围", "userDirection.quote": "用户实际原话", "userDirection.fields": "实际字段到值的对象；仅本次单 Owner 范围。" } },
}
export function nativeDescription(name, options) {
  if (!Object.hasOwn(nativeFallback, name)) throw new TypeError("未知原生说明名称")
  const fallback = nativeFallback[name]
  const current = loadHelpGroup("native", options).data?.[name]
  return { description: current?.description ?? fallback.description, parameterDescriptions: { ...fallback.parameterDescriptions, ...current?.parameterDescriptions }, outputDescriptions: { ...current?.outputDescriptions } }
}
