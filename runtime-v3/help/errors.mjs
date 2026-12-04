import { COMMAND_SPECS, commandUsage } from "./contract.mjs"
import { loadHelpGroup } from "./content.mjs"

// 波次间缺内容时仍给本次真缺陷及现有危险操作的准确恢复指路。最终文案由各组 fixes 提供。
const safeUnknown = "先核原操作是否已提交及原会话/报告，保留已有事实；不能判定则暂停并请用户或维护者处理，不盲目重投。"
export function shortLiteral(value, limit = 160) {
  const s = typeof value === "string" ? value : value === null ? "null" : Array.isArray(value) ? "<array>" : typeof value === "object" ? "<object>" : String(value)
  return JSON.stringify(s.length > limit ? s.slice(0, limit) + "…" : s)
}
const fallback = {
  TASK_HISTORY_ONLY:"旧任务仅供查资料；核实旧写者停写，以不同名字 open 并真实重新授权，不复制卡或派单。",
  PROTOCOL_UNSUPPORTED:"保留原件，核对支持的协议版本；不得降级运行或手改标识。",
  AUTH_KEY_REQUIRED:"按 missingKeys 核对具体动作与实际资源；由 Human 在 intent --access 明示所缺权限，确认后再操作。成员若无法完成原合同则交 blocked，保留原清单。",
  AUTH_ACTOR_INVALID:"从本任务实际绑定的 Lead 或获派成员会话执行，不靠角色名或卡号冒名。",
  AUTH_RESOURCE_INVALID:"核对实际目标的任务、阶段、包生命期及完整地址；旧资源不可访问新对象。",
  AUTH_ITEM_INVALID:"使用已知动作、实际资源及有限期限；查 open/intent --access，不能授未知范围。",
  AUTH_PATH_ALIAS:"核对真实文件与目录身份，按物理对象分配唯一写者；无法确认则使用隔离工作区。",
  SEAL_SIGNER_UNRESOLVED:"不代签；保留原卡供 Human 本人确认，或由 Human 明确委派可核身份的非作者再签。",
  CHECK_SCOPE_INVALID:"核对实际失败及本次确切义务调整、派单项号和具体证据；未关闭的失败不可改写成 pass。",
  ROUTE_REQUIRED:"只处理本次显式指定的分叉；依法登记匹配的实际选择或撤回对应义务，不走默认边。",
  WORKFLOW_EDGE_INVALID:"核对图上的唯一 pass 或明确的 defaultOutcome/onExplicit，不按边顺序猜测。",
  TASK_EXISTS: "先用 tw run --task <实际名> 核状态；新工作用另一个合法任务名，不覆盖原任务。",
  TASK_NOT_FOUND: "核对当前项目及实际派单的任务名；只有 Lead 确认新工作后才用 tw open。",
  TASK_NAME_INVALID: "任务名用小写字母或数字开头，其后小写字母、数字或连字符，共 1–64 字符。",
  OPEN_INPUT_REQUIRED: "tw open --name <任务名> --objective <目标>，可选 --entry <阶段>。",
  ENTRY_UNKNOWN: "检查当前 workflow 声明的阶段后修正 --entry。",
  ARCHIVE_INCOMPLETE: "保留活动任务和归档，核对完整性与可信备份，由用户/维护者决定如何恢复，不能直接删除。",
  LOCK_UNAVAILABLE: "核原调用和并发写者是否结束；确定操作未提交且安全时再重试。",
  LOCK_CORRUPT: "保留事实，等内置锁恢复；持续异常由维护者核实，不随手删除锁。",
  ROLES_CORRUPT: "保留原 agents.json 与会话 ID，从可信备份或经核验的原映射恢复；不能用 roles --resolve 重建映射，无法核验时请用户决定。",
  AGENTS_STATE_CORRUPT: "保留账本与会话 ID，从可信备份或经核验的原映射恢复；不能用 roles --resolve 猜造映射。",
  RESTORE_BASELINE_UNAVAILABLE: "先 tw restore --task <任务> --path <文件> --list；核 versions[].authority 并由 Human 明确授予所选恢复权限；无快照又无候选且原验收请求不可恢复，按实际 H 用 refresh-artifacts --retake 准备原范围取证。不能猜恢复源。",
  RESTORE_SOURCE_INVALID: "用 tw restore --task <任务> --path <文件> --list，从 versions 选有效 reportId@ver；坏版不可选。",
  ARCHIVE_CONFIRM_REQUIRED: "完整呈现归档影响，经真实用户同意后用 tw archive --task <任务> --confirm（无值）；取消则不调用。",
  PLAN_REJECTED: '按原因修正 --packages 数组，例如 [{"id":"alpha","writable":["docs/a.md:design"],"done":["完成方案"],"model":{"provider":"sample-provider","modelName":"sample-model"},"dependsOn":[]}]。相同/祖先路径不能重复授权，model/tier 二选一；未决或在途先走原恢复出口。',
  MODEL_REF_INVALID: '使用 {"provider":"sample-provider","modelName":"sample-model"}，effort/family 可选非空；effort 不设时省略，禁止 none。',
  PLAN_MODEL_UNRESOLVED: "用 tw models 核实际所需档位；补配置或显式提供合法 ModelRef 对象；不猜模型。",
  DECISION_STALE: "核当前卡与实际展示记录，按原被答卡 ID 和原序号决定；失效按原入口重签或合法取消，不挪用旧答复。",
  GAP_ID_DUPLICATE: "新增 gap 使用唯一 id 或省略自动分配；遇历史歧义答复，先核完整问题及用户方向，走原修订或终止路径，不猜首项。",
  INTAKE_REJECTED: "逐项修正 reasons，保持真实派单 key 和原有效制品；身份/基线失鲜由 Lead 核对新波，授权争议以 blocked 空清单报告。",
  RELEASE_KEY_UNKNOWN: "核对已作废 Owner 的实际派单 key，不猜 key。",
  RELEASE_KEY_NOT_OWNER: "解除只适用于已作废 Owner；使用实际 Owner 派单。",
  RELEASE_KEY_NOT_RETIRED: "尚未作废；按实际未结波依法 retire 后再核实停写。",
  RELEASE_SESSION_UNRESOLVED: "保留原文件和 ID，从可信原映射恢复，不能猜停写。",
  RELEASE_SESSION_IN_USE: "原会话仍被未结派单使用，先合法结束/作废并实际核实。",
  RELEASE_SCOPE_UNKNOWN: "原冻结范围不可验证，保留原事实，核对授权范围及会话。",
  DISPATCH_ABORTED: "已安全结清的受控首派由 Lead 修配置重新推进，不用旧 key。",
  ABORT_NOT_ELIGIBLE: "不是已证未启动的受控首派，保留原会话，按合法在途恢复。",
  AGENT_MAP_CONFLICT: "保留原映射，核实际合法会话目标；不改 ID 绕过冲突。",
  ROLES_UNRESOLVED: "tw models 查缺档；映射可信时按明确用户方向 roles --set 或独立 --resolve。",
  PACKAGE_MODEL_UNRESOLVED: "核包级固化模型；按实际方向 plan 明确对象或合法复用 roles.owner。",
  REQUIRES_FRESH_SESSION: "按已有会话换模型专用卡的实际选项请用户决定，不手工换 ID。",
  RELEASE_EVIDENCE_INCOMPLETE: "真实核实后补非空 --quote 与 --reason，若给 --method 须非空。",
  INTAKE_RAW_REQUIRED: "用 tw intent --task <任务> --raw-requirement <实际原文> 补漏，无法核实先请用户。",
  INTAKE_ROLES_UNRESOLVED: "tw models 核缺档；登记簿可信方按用户方向 roles --resolve 或 roles --set，补实际所需角色。",
  INTAKE_UNCONFIRMED: "用原推进通道核当前完整确认卡，按真实用户答复与 ID 登记后再派发。",
  INTAKE_FINGERPRINT_STALE: "核当前合同与完整确认卡，原推进通道重签并请用户实际确认。",
  DISPATCH_INPUT_REQUIRED: "单 Owner 声明 --writable <path>:<kind> 或独立 --writable none；DSH 用 writables 数组或字面 none。",
  ATTEMPT_WRITER_SAFETY_UNKNOWN: "暂停重叠范围，依法作废且真实核实停写后才用 tw release-writer。",
  STATE_CORRUPT: "保留原任务和记录，从可信事实或备份核对恢复，证据不足不猜测重建。",
  TW_DISPATCH_WRITABLES_INVALID: 'writables 用 [{"path":"docs/a.md","kind":"design"}] 或字面 "none"；两字段 trim 后非空，kind 不含冒号；省略/[] 沿用。',
  TW_DSH_CONFIG_UNRESOLVED: '核当前配置快照；严格只读帮助如 {"args":["help","plan"]} 可降级，业务不猜配置。',
  TW_CWD_UNRESOLVED: "先确认正确项目的 DSH 会话工作目录。",
  TW_DISPATCH_CWD_UNRESOLVED: "先确认正确项目的 DSH 会话工作目录。",
  TW_DISPATCH_TASK_REQUIRED: "task 填 tw open 创建的实际任务名。",
}

export function renderFailure({ command, code = "RUNTIME_ERROR", message, reasons, issues, operation, surface = "cli", ...fields }, options) {
  // 来自 CLI 的透传修法不被平台覆盖；否则按实际结构化分支查本组，再查公用组。
  const group = Object.hasOwn(COMMAND_SPECS, command) ? COMMAND_SPECS[command].group : null
  const groups = [...new Set([group, surface === "cli" ? "topics" : "native", ...(surface === "cli" ? [] : ["topics"])].filter(Boolean))]
  const data = groups.map((g) => loadHelpGroup(g, options).data).filter(Boolean)
  const entries = data.flatMap((d, index) => (Object.hasOwn(d.fixes, code) ? d.fixes[code] : []).map((entry) => ({ ...entry, groupIndex: index, data: d })))
  const normalizedIssues = issues?.map((issue) => {
    const info = group && issue.flag?.startsWith("--") ? COMMAND_SPECS[command].flags[issue.flag.slice(2)] : null
    return info && !issue.expected && ["json-syntax", "json-shape"].includes(issue.rule) ? { ...issue, expected: info.type } : issue
  })
  const tags = normalizedIssues?.length ? normalizedIssues : [{}]
  const picked = tags.map(({ rule }) => {
    const facts = { command, code, rule, operation, surface }
    return entries.filter((entry) => Object.entries(entry.when).every(([k, v]) => facts[k] === v)).sort((a, b) => Object.keys(b.when).length - Object.keys(a.when).length || a.groupIndex - b.groupIndex)[0]
  }).filter(Boolean)
  const fixes = [...new Set(picked.map((entry) => entry.fix))]
  let fix = fields.fix ?? (fixes.length ? fixes.join("\n") : (code === "RELEASE_EVIDENCE_INCOMPLETE" && operation === "revoke" ? "撤销用 --revoke 与非空 --reason；禁止 --quote/--method。" : fallback[code]))
  if (!fix) fix = code === "USAGE" && group ? commandUsage(command) + "；查 tw " + command + " --help。" : code === "USAGE" ? "查 tw help 的已登记命令和主题。" : safeUnknown + (group ? " 查 tw " + command + " --help。" : "")
  const selectedExample = picked.find((entry) => entry.example)
  const example = typeof selectedExample?.example === "string" ? Object.values(selectedExample.data.commands ?? {}).flatMap((d) => d.examples).find((e) => e.id === selectedExample.example) : selectedExample?.example
  return { ...fields, ok: false, code, message: String(message ?? "本次操作未能确认成功"), ...(reasons !== undefined ? { reasons } : {}), ...(normalizedIssues?.length ? { issues: normalizedIssues } : {}), ...(operation ? { operation } : {}), fix, ...(example ? { example } : {}) }
}
