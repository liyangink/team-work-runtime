import { COMMAND_SPECS } from "./contract.mjs"
import { loadHelpGroup } from "./content.mjs"

// 只为新派单生成。动态路径清单与 key 来自调用者的当前有效报告，绝不扫描目录或改旧冻结正文。
export function renderMemberActionHint({ task, key, role, outcome = "delivered", hasWritable = true, baseline = null, recheck=false, commandPrefix = "tw" }, options) {
  const notices = loadHelpGroup("member-review", options).data?.dispatchNotices ?? {}
  const command = role === "owner" ? "deliver" : "review"
  const pair = (name, value) => {
    if (COMMAND_SPECS[command].flags[name]?.arity !== 1) throw new TypeError("成员提示与命令语法不一致：" + name)
    return " --" + name + " " + value
  }
  const base = commandPrefix + " " + command + pair("task", task) + pair("key", key)
  if (role !== "owner") {
    const actionHint = role==="expert"?base+pair("technical","<实际技术结论>")+pair("form","<ready|revise|refer>")+pair("because","<实际依据>")+pair("confidence","<low|medium|high>")+pair("next","<具体建议>"):base+pair("recommendation","<accept|rework|escalate>")+pair("summary","<一句话>")
    return { actionHint, baselineNotice: "", dispatchExample: actionHint }
  }
  const call = base + pair("outcome", outcome) + pair("summary", "<一句话>")
  const example = call + (outcome === "blocked" || recheck || !hasWritable&&!baseline?.paths?.length ? "" : pair("path", "<文件路径>"))
  const navigation="逐项 --path 登记完整清单；只读保留项原样重列。真实检查用 --pass-check/--fail-check/--not-run-check 的 new:说明 或冻结 C号；原单更正当前失败用 F号；无观察用 --no-checks。blocked 空路径保留原版。"
  let baselineNotice
  if (!baseline) baselineNotice = notices["D-deliver-base-none"] ?? "当前无上一条有效报告：本次登记本包的初始完整清单。"
  else if (!baseline.paths.length) baselineNotice = "上一条有效报告（" + baseline.reportId + " v" + baseline.ver + "）清单为空：" + (notices["D-deliver-base-empty"] ?? "本次登记本包当前阶段的完整清单。")
  else baselineNotice = "该包上一条未作废有效报告（" + baseline.reportId + " v" + baseline.ver + "）的完整路径清单：\n" + baseline.paths.map((p) => "- " + p).join("\n") + "\n" + (notices["D-deliver-base-kept"] ?? "交付时重新列出所有应保留文件；实际移出须有权限。")
  return { actionHint: example + "（" + (notices["D-deliver-call"] ?? navigation) + "）", baselineNotice, dispatchExample: example + (notices["D-deliver-example"] ? "（" + notices["D-deliver-example"] + "）" : "") }
}