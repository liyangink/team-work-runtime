import { COMMAND_SPECS, GLOBAL_SPECS, HELP_TOPICS, KNOWN_COMMANDS, canonicalCommand } from "./contract.mjs"

const helpFlag = (token) => token === "-h" || token === "--help"
const known = (object, key) => Object.hasOwn(object, key)

// 严格降级只接受无其他业务/全局参数的精确只读查询。
export function isStrictReadOnlyHelpArgs(argv) {
  if (!Array.isArray(argv) || !argv.length || argv.some((item) => typeof item !== "string")) return false
  if (argv.length === 1) return argv[0] === "help" || helpFlag(argv[0])
  if (argv.length === 2 && KNOWN_COMMANDS.has(canonicalCommand(argv[0])) && helpFlag(argv[1])) return true
  return argv[0] === "help" && (argv.length === 2 && KNOWN_COMMANDS.has(canonicalCommand(argv[1])) || known(HELP_TOPICS, argv.slice(1).join(" ")) && argv.slice(1).every((word) => !word.includes(" ")))
}

// 同一次 token 消费识别全局选项、业务值、帮助选项；全局根不能吞文本值。
// values 为原始单值/保序重复数组，只有新 paths-json 在此解码；flags 仅无值开关。
export function parseCommand(argv, { allowGlobal = true, classifyOnly = false } = {}) {
  const global = {}, values = {}, flags = {}, issues = []
  const messages = []
  let command, helpInOption = false, helpInValue = false, legacy = [], helpWords = []
  const issue = (rule, message, details = {}) => { issues.push({ rule, ...details }); messages.push(message) }
  const error = () => ({ kind: "error", command, code: "USAGE", issues, message: messages.join("；"), global })
  if (!Array.isArray(argv) || !argv.length) {
    issue("unknown-command", "需要命令；运行 tw help 查看入口")
    return error()
  }
  for (let i = 0; i < argv.length; ) {
    const token = argv[i]
    if (allowGlobal && typeof token === "string" && token.startsWith("--") && known(GLOBAL_SPECS, token.slice(2))) {
      const name = token.slice(2)
      if (i + 1 >= argv.length) { issue("missing-value", token + " 缺少值", { flag: token }); i++; continue }
      // 原终端只取第一次声明；多重根选择不作为新的全局防御议题。
      if (!known(global, name)) global[name] = argv[i + 1]
      else issue("duplicate-flag", token + " 只能指定一次", { flag: token })
      i += 2
      continue
    }
    if (!command) { command = canonicalCommand(token); i++; continue }
    if (command === "help" || helpFlag(command)) { helpWords.push(token); i++; continue }
    if (!KNOWN_COMMANDS.has(command)) { i++; continue }
    const spec = COMMAND_SPECS[command]
    if (helpFlag(token)) {
      if (helpInOption) issue("duplicate-flag", "帮助选项只能出现一次", { flag: token })
      helpInOption = true; i++; continue
    }
    if (typeof token === "string" && !token.startsWith("-") && spec.positionals?.length){if(known(values,"task"))issue("duplicate-flag","任务位置槽与 --task 二选一",{flag:"--task"});else values.task=token;i++;continue}
    if (typeof token !== "string" || !token.startsWith("--") || token === "--") {
      issue("positional-token", "第 " + (i + 1) + " 个参数为游离值；每个值须有对应旗标", { path: "argv[" + i + "]" }); i++; continue
    }
    const name = token.slice(2)
    const entry = known(spec.flags, name) ? spec.flags[name] : null
    if (!entry) {
      issue("unknown-flag", "不支持的参数（位置 " + (i + 1) + "）：" + token.slice(0, 100), { flag: token.slice(0, 100) }); i++; continue
    }
    const target = entry.arity ? values : flags
    if (known(target, name) && !entry.repeatable) issue("duplicate-flag", token + " 只能出现一次", { flag: token })
    if (!entry.arity) {
      flags[name] = true
      if (i + 1 < argv.length && !helpFlag(argv[i + 1]) && !(typeof argv[i + 1] === "string" && argv[i + 1].startsWith("--"))) {
        issue("boolean-value", token + " 是布尔开关，不接受参数值", { flag: token }); i += 2
      } else i++
      continue
    }
    const next = argv[i + 1]
    if (i + 1 >= argv.length || !spec.paired && typeof next === "string" && next.startsWith("--") && known(spec.flags, next.slice(2))) {
      issue("missing-value", token + " 缺少参数值", { flag: token }); i++; continue
    }
    if (helpFlag(next)) {
      if (entry.literalHelp) helpInValue = true
      else issue("help-slot", token + " 的非文本值与帮助选项存在歧义", { flag: token })
    }
    if (entry.repeatable) (values[name] ??= []).push(next)
    else values[name] = next
    if (entry.legacyRejected) legacy.push([name, entry.rejection])
    i += 2
  }
  if (command === "help" || helpFlag(command)) {
    let query
    if (!helpWords.length || command === "help" && helpWords.length === 1 && helpFlag(helpWords[0])) query = { kind: "root" }
    else if (command === "help" && helpWords.length === 1 && KNOWN_COMMANDS.has(canonicalCommand(helpWords[0]))) query = { kind: "command", command: canonicalCommand(helpWords[0]) }
    else if (command === "help" && helpWords.every((word) => typeof word === "string" && !word.includes(" ")) && known(HELP_TOPICS, helpWords.join(" "))) query = HELP_TOPICS[helpWords.join(" ")]
    else issue("unknown-help", "未知或不完整的帮助主题；查看 tw help、tw help <命令>、tw help tw-dispatch、tw help lead [decision|dispatch|progress]、tw help clarity public|review")
    return issues.length ? error() : { kind: "help", query, global }
  }
  if (!KNOWN_COMMANDS.has(command)) { issue("unknown-command", "未知命令；运行 tw help 查看全部命令"); return error() }
  if (helpInOption || helpInValue) {
    if (issues.length || helpInOption && helpInValue) {
      issue("help-slot", "选项位存在歧义；请独立运行 tw " + command + " --help")
      return error()
    }
    if (helpInOption) {
      return { kind: "help", query: { kind: "command", command }, global }
    }
  }
  if (classifyOnly) return { kind: "command", command, values, flags, global }
  if (issues.length) return error()
  for (const [name, message] of legacy) issue("legacy-flag", message, { flag: "--" + name })
  const has = (name) => known(values, name) || known(flags, name)
  for (const [name, spec] of Object.entries(COMMAND_SPECS[command].flags)) {
    if (!has(name)) continue
    if (spec.pairedWith && !has(spec.pairedWith)) issue(command === "intent" ? "gap-answer-pair" : command==="review"?"review-verdict":"plan-recovery-mode", "--" + name + " 必须与 --" + spec.pairedWith + " 成对使用", { flag: "--" + spec.pairedWith })
    if (!spec.businessCondition) for (const other of spec.forbiddenWith ?? []) if (has(other)) {
      issue(command === "roles" ? "roles-mode" : command==="review"?"review-verdict":command==="plan"?"plan-shape":"paths-mode", "--" + name + " 不能与 --" + other + " 同时使用", { flag: "--" + name })
    }
  }
  // 缺整项的领域必填条件仍由原业务错误与报告聚合处理。
  if (COMMAND_SPECS[command].positionals&&(!has("task")||typeof values.task!=="string"||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(values.task))){issue("missing-value","请提供实际合法任务名（位置槽或 --task，二选一）",{flag:"--task"})}
  if (command === "decide" && (!has("choice") || values.choice === "")) issue("missing-value", "decide 必须提供 --choice <实际选项序号>", { flag: "--choice" })
  for (const [name, spec] of Object.entries(COMMAND_SPECS[command].flags)) {
    if (spec.nonBlankWhen && Object.entries(spec.nonBlankWhen).every(([flag, value]) => values[flag] === value) && (typeof values[name] !== "string" || !values[name].trim())) issue("route-basis", "skip 必须给出非空白 --" + name + " <跳过依据>", { flag: "--" + name })
  }
  if (command === "deliver" && has("paths-json")) {
    let parsed
    try { parsed = JSON.parse(values["paths-json"]) } catch { issue("json-syntax", "--paths-json 不是合法 JSON", { flag: "--paths-json", expected: "string[]" }) }
    if (!issues.length) {
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) issue("json-shape", "--paths-json 必须是完整 JSON 字符串数组", { flag: "--paths-json", expected: "string[]" })
      else values["paths-json"] = parsed
    }
  }
  return issues.length ? error() : { kind: "command", command, values, flags, global }
}

// 兼容旧分类 API；业务校验不把普通错参伪装成帮助查询。
export function classifyHelpQuery(argv) {
  if (!Array.isArray(argv) || !argv.length) return { kind: "none" }
  const result = parseCommand(argv, { classifyOnly: true })
  if (result.kind === "help") return result.query
  if (result.kind === "error" && (argv[0] === "help" || argv.some(helpFlag))) return { kind: "invalid", message: result.message }
  return { kind: "none" }
}
