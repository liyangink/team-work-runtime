import { COMMAND_SPECS } from "./contract.mjs"
import { loadHelpGroup } from "./content.mjs"

// 只为新派单生成。动态路径清单与 key 来自调用者的当前有效报告，绝不扫描目录或改旧冻结正文。
export function renderMemberActionHint({ task, key, role, outcome = "delivered", hasWritable = true, baseline = null, commandPrefix = "tw" }, options) {
  const notices = loadHelpGroup("member-review", options).data?.dispatchNotices ?? {}
  const command = role === "owner" ? "deliver" : "review"
  const pair = (name, value) => {
    if (COMMAND_SPECS[command].flags[name]?.arity !== 1) throw new TypeError("成员提示与命令语法不一致：" + name)
    return " --" + name + " " + value
  }
  const base = commandPrefix + " " + command + pair("task", task) + pair("key", key)
  if (role !== "owner") {
    const actionHint = base + pair("recommendation", "<" + COMMAND_SPECS.review.flags.recommendation.enum.join("|") + ">") + pair("summary", "<一句话>") + (role === "expert" ? pair("verdict", "<JSON: outcome|rationale|confidence|recommendedAction>") : "")
    return { actionHint, baselineNotice: "", dispatchExample: actionHint }
  }
  const call = base + pair("outcome", outcome) + pair("summary", "<一句话>")
  const example = call + (outcome === "blocked" || !hasWritable ? "" : pair("paths-json", "<完整JSON字符串数组>"))
  const navigation = "完整清单：--paths-json 一个 JSON 字符串数组（逗号文件名必须用它），普通路径也可逐项重复 --paths；二者不混用，不在单旗标后堆空格分隔路径。blocked 或已授权无文件可不传清单旗标或用 JSON []；查 tw help deliver。"
  let baselineNotice
  if (!baseline) baselineNotice = notices["D-deliver-base-none"] ?? "当前无上一条有效报告：本次登记本包的初始完整清单。"
  else if (!baseline.paths.length) baselineNotice = "上一条有效报告（" + baseline.reportId + " v" + baseline.ver + "）清单为空：" + (notices["D-deliver-base-empty"] ?? "本次登记本包当前阶段的完整清单。")
  else baselineNotice = "该包上一条未作废有效报告（" + baseline.reportId + " v" + baseline.ver + "）的完整路径清单：\n" + baseline.paths.map((p) => "- " + p).join("\n") + "\n" + (notices["D-deliver-base-kept"] ?? "交付时重新列出所有要保留的文件；未列入即移出有效清单，磁盘文件保留。")
  return { actionHint: example + "（" + (notices["D-deliver-call"] ?? navigation) + "）", baselineNotice, dispatchExample: example + (notices["D-deliver-example"] ? "（" + notices["D-deliver-example"] + "）" : "") }
}
