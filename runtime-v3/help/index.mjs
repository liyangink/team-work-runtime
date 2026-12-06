import { COMMAND_SPECS, HELP_TOPICS, publicParameters, commandUsage, GLOBAL_SPECS, EXPERT_FORMS,FINDING_SPEC,EXPLICIT_DECISION_KINDS } from "./contract.mjs"
import { ACCESS_SPEC } from "../domain/access.mjs"
import { loadHelpGroup, COMMAND_GROUPS, DEFAULT_PACKAGE_ROOT, nativeDescription } from "./content.mjs"
import { resolveLeadGeneralRules, resolveLeadRules, splitDecisionRules, CONFIRMATION_FACTS_HINT, inspectClarityHelp } from "../rules.mjs"

function rootHelp(options) {
  const groups = new Map(COMMAND_GROUPS.map((g) => [g, loadHelpGroup(g, options)]))
  const topics = loadHelpGroup("topics", options)
  const overview = topics.data?.overview
  return {
    ok: true,
    complete: topics.complete && [...groups.values()].every((g) => g.complete),
    diagnostics: [...groups.values(), topics].flatMap((g) => g.diagnostics),
    commands: Object.fromEntries(Object.entries(COMMAND_SPECS).filter(([,spec])=>spec.group!=="recovery-ops").map(([name,spec])=>[name,groups.get(spec.group).data?.commands[name].summary??"tw help "+name])),
    operations:{title:"配置/恢复/运维（按实际要求查单命令帮助）",commands:Object.keys(COMMAND_SPECS).filter(name=>COMMAND_SPECS[name].group==="recovery-ops"),usage:"tw help <命令>"},
    topics: overview ? [overview["H1-1"], overview["H1-2"]] : ["tw help <命令> 或 tw <命令> --help", ...Object.keys(HELP_TOPICS).map((topic) => "tw help " + topic)],
    notes: overview ? [overview["H1-3"], overview["H1-4"], overview["H1-5"], topics.data.shared["P-root"], topics.data.shared["P-exit"]] : ["开工时 Lead 查 tw help lead；成员查 tw help deliver 或 tw help review。终端 --project-root 优先于 TW_PROJECT_ROOT、cwd。"],
  }
}

function commandHelp(command, options) {
  const spec = COMMAND_SPECS[command]
  const group = loadHelpGroup(spec.group, options), shared = loadHelpGroup("topics", options)
  const detail = group.data?.commands[command]
  const used = new Set()
  const parameters = publicParameters(command).map((parameter) => {
    const names = spec.flags[parameter.flag.slice(2)].shared ?? []
    const parts = names.filter((key) => !used.has(key)).flatMap((key) => {
      used.add(key)
      return shared.data?.shared[key] ? [shared.data.shared[key]] : []
    })
    if (detail?.parameterNotes[parameter.flag]) parts.push(detail.parameterNotes[parameter.flag])
    return { ...parameter, description: parts.join("\n") }
  })
  return {
    ok: true, command, complete: group.complete && shared.complete,
    diagnostics: [...group.diagnostics, ...shared.diagnostics],
    usage: commandUsage(command),...(spec.positionals?{positionals:spec.positionals,aliases:command==="status"?["run"]:[]}:{}),...(command==="review"?{expertForms:EXPERT_FORMS,findingSpec:FINDING_SPEC}:{}),...(command==="decide"?{explicitDecisionKinds:EXPLICIT_DECISION_KINDS}:{}),...(["open","intent"].includes(command)?{accessSpec:ACCESS_SPEC}:{}), summary: detail?.summary ?? "静态命令说明暂缺，以下为实际参数规格。", parameters,
    branchNotes: detail?.branchNotes ?? [], examples: detail?.examples ?? [], notes: detail?.notes ?? [], seeAlso: detail?.seeAlso ?? ["tw help"],
  }
}

function dispatchTopicHelp(options) {
  const group = loadHelpGroup("topics", options), native = loadHelpGroup("native", options)
  const topic = group.data?.topics["tw-dispatch"]
  const descriptions = nativeDescription("tw-dispatch", options).parameterDescriptions
  return { ok: true, topic: "tw-dispatch", complete: group.complete && native.complete,
    diagnostics: [...group.diagnostics, ...native.diagnostics],
    tool: "tw-dispatch", usage: "tw-dispatch({task,note?})",
    parameters: [
      { name: "task", required: true, type: "string", description: descriptions.task },
      { name: "note", required: false, type: "string", description: descriptions.note },

    ],
    sections: topic?.sections ?? {}, examples: topic?.examples ?? [], nativeExamples: topic?.nativeExamples ?? [],
    notes: topic?.notes ?? ["awaiting-user 静止；recover 先核原状态，不盲目重投。"],
    seeAlso: topic?.seeAlso ?? ["tw help dispatch-plan", "tw help lead decision", "tw help agent-map", "tw help release-writer"],
  }
}

async function leadTopicHelp({
  point = "general",
  projectRoot = process.cwd(),
  packageRoot = DEFAULT_PACKAGE_ROOT,
  userRulesRoot,
  readdirFn,
  readFileFn,
} = {}) {
  const diagnostics = []
  const sourceFiles = []
  if (point === "general") {
    const lead = await resolveLeadGeneralRules({
      projectRoot,
      packageRoot,
      ...(userRulesRoot !== undefined ? { userRulesRoot } : {}),
      diagnostics,
      sourceFiles,
      ...(readdirFn ? { readdirFn } : {}),
      ...(readFileFn ? { readFileFn } : {}),
    })
    const explicitlyCleared = sourceFiles.some((item) => item.status === "empty-override" || item.status === "empty")
    if (!lead.text && diagnostics.length > 0 && !explicitlyCleared) {
      const primary = diagnostics[0]
      return {
        ok: false,
        topic: "lead",
        point: "general",
        complete: false,
        code: primary.code,
        message: "Lead 通用规则不可读：" + primary.message,
        fix: primary.fix,
        leadGeneralRules: "",
        leadGeneralRulesSources: [],
        sourceFiles,
        diagnostics,
      }
    }
    return {
      ok: true,
      topic: "lead",
      point: "general",
      complete: diagnostics.length === 0,
      leadGeneralRules: lead.text,
      leadGeneralRulesSources: lead.sources,
      sourceFiles,
      diagnostics,
      notes: [
        "采用三层选择器（用户公共 ~/.team-work/rules/lead/README.md 优先 → 包内默认回退 → 项目根 .team-work/rules/lead/README.md 追加）。",
        "具体时点规则（decision / dispatch / progress）仅在对应卡片呈现时按需反吐，或通过 tw help lead <decision|dispatch|progress> 主动查询。",
      ],
      seeAlso: ["tw help lead decision", "tw help lead dispatch", "tw help lead progress"],
    }
  }
  const rules = await resolveLeadRules({
    kind: point,
    projectRoot,
    packageRoot,
    ...(userRulesRoot !== undefined ? { userRulesRoot } : {}),
    diagnostics,
    sourceFiles,
    ...(readdirFn ? { readdirFn } : {}),
    ...(readFileFn ? { readFileFn } : {}),
  })
  const text = rules.map((r) => r.text.trim()).filter(Boolean).join("\n\n")
  const split = point === "decision" ? splitDecisionRules(text) : null
  return {
    ok: true,
    topic: "lead",
    point,
    sources: rules.map(({ text: _text, ...source }) => source),
    ...(!split ? { text } : {}),
    ...(split ? {
      sections: {
        review: split.review,
        confirmation: split.confirmation,
      },
      confirmationFactsHint: CONFIRMATION_FACTS_HINT,
      applicability: {
        review: "仅适用于非失效 technical-review 或 human-gate（design-approval / final-acceptance / scoped-final-*），呈现时另附 clarity 审阅短节选（shortReview）",
        confirmation: "仅适用于带 factsVersion 与 facts 的结构化确认卡（intent / artifact-refresh / package-recovery），呈现时始终先附 confirmationFactsHint 固定底线",
      },
    } : {}),
    sourceFiles,
    complete: diagnostics.length === 0,
    diagnostics,
    seeAlso: ["tw help lead", "tw help clarity review", "tw help clarity public"],
  }
}

// 专题正文来自实际规则选择器，静态导航与例库另行装配；任一资源缺损都不能标为完整。
function withTopicContent(result, topicId, options) {
  const staticGroup = loadHelpGroup("topics", options)
  const topic = staticGroup.data?.topics[topicId]
  return {
    ...result,
    complete: result.complete && staticGroup.complete,
    diagnostics: [...result.diagnostics, ...staticGroup.diagnostics],
    examples: topic?.examples ?? [],
    ...(topic?.nativeExamples ? { nativeExamples: topic.nativeExamples } : {}),
    ...(topic?.sections ? { navigation: topic.sections } : {}),
    ...(topic ? { notes: topic.notes, seeAlso: topic.seeAlso } : {}),
  }
}

// 实际规则选择器保持原接口和诊断；只收缩帮助中的重复呈现，不改卡片自动呈现。
export async function getHelp(query, options = {}) {
  if (query.kind === "root") return rootHelp(options)
  if (query.kind === "command" && Object.hasOwn(COMMAND_SPECS, query.command)) return commandHelp(query.command, options)
  if (query.kind === "topic" && query.topic === "tw-dispatch") return dispatchTopicHelp(options)
  if (query.kind === "topic" && query.topic === "lead") {
    const result = await leadTopicHelp({ ...options, point: query.point })
    return withTopicContent(result, query.point === "general" ? "lead" : "lead " + query.point, options)
  }
  if (query.kind === "topic" && query.topic === "clarity") {
    const { text: _duplicate, ...result } = await inspectClarityHelp({ subtopic: query.subtopic, ...(options.packageRoot !== undefined ? { packageRoot: options.packageRoot } : {}), ...(options.readFileFn ? { read: options.readFileFn } : {}) })
    return withTopicContent(result, "clarity " + query.subtopic, options)
  }
  throw Object.assign(new Error("未知帮助查询；运行 tw help"), { code: "USAGE" })
}
