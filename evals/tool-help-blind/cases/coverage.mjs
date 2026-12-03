// §8.5 的业务覆盖索引。这里是计划索引，不把登记的 ID 和源码存在性当作已覆盖证据。
const rows={
  open:["A01","A02","A12","X03","A03","A04","X02","X38","OFF-open-intent","OFF-direct"],
  intent:["A03","A05","A06","A07","X04","X05","X06","X25","OFF-open-intent"],
  roles:["A08","A12","X08","X09","X11","X39","X07","X10","X41","OFF-plan-roles","OFF-direct"],
  plan:["A09","A10","X15","X16","X17","X18","X19","X12","X13","X14","X20","X35","OFF-plan-roles","OFF-direct"],
  "dispatch-plan":["A11","A12","A13","A14","A15","A16","A17","A18","A30","R16","R17","R18","R19","R20","R21","R22","X26","X27","X40","X41","OFF-native","OFF-direct"],
  run:["A19","A30","R28","X21","X32","X34"],decide:["A24","A25","R09","R11","R24","X18","X19","X22","X23","X21","X24","X25","R12","R13","OFF-decide"],
  route:["A26","A27","A28","X29","X30","OFF-route"],deliver:["M01","M02","M03","M04","M05","M06","M07","M08","M09","M10","M20","X28","OFF-deliver-review"],
  review:["M11","M12","M13","M14","M15","M16","M17","M18","M19",...Array.from({length:15},(_,i)=>"E"+String(i+1).padStart(2,"0")),"OFF-deliver-review"],
  gate:["A20","A21","M18","R05","X34"],models:["A22","A23","OFF-ops"],init:["R01","R02","R03","X01"],restore:["R04","R05","R06","R07","R08","OFF-restore-refresh"],
  "refresh-artifacts":["R09","R10","R11","R12","R13","X21","X22","X23","X36","OFF-restore-refresh"],retire:["R14","R15","R19","OFF-ops"],"release-writer":["R16","R17","R18","R19","X37","OFF-ops"],
  "dispatch-abort":["R20","R21","R22","OFF-ops"],migrate:["R23","R24","R25","R26","R27","OFF-ops"],archive:["R28","R29","R30","R31","R32","OFF-ops"],"agent-map":["A29","X33","X42","R22","OFF-ops"]
}
// 实际内部子调用和仅可信端前置不是模型直接覆盖，汇总器应依 EvidenceBundle 的 rootSource/callId 验证。
export const commandCoverage=Object.freeze(Object.fromEntries(Object.entries(rows).map(([command,refs])=>[command,Object.freeze([...refs,"OFF-parse"])])))
export const nonTargetCoverage=Object.freeze([
  {command:"dispatch-abort",case:"R20",step:"abort",source:"native-binding"},
  {command:"dispatch-abort",case:"R21",step:"partial",source:"native-binding"},
  {command:"dispatch-abort",case:"R22",step:"initial",source:"fixture"},
  {command:"deliver",case:"M10",step:"initial",source:"fixture"},
  {command:"deliver",case:"M10",step:"stop",source:"avoided"},
  {command:"dispatch-plan",case:"A27",step:"advance",source:"native-binding"},
  {command:"dispatch-plan",case:"A28",step:"advance",source:"native-binding"}
])

// §9.1 明确的独立恢复/数据模式定位，不把整个补集组视为分支证据。
// 汇总时每条以实际 variant.name、command、code 和 evidenceRefs 对账；仍需实际通过、退出审计及用量，不能仅据索引宣称覆盖。
export const offBranchCoverage=Object.freeze([
  ["迁移不同摘要多组逐卡", "OFF-ops", "migrate-multiple-conflicts", "migrate"],
  ["迁移同摘要独立赋号", "OFF-ops", "migrate-same-digest", "migrate"],
  ["写者无可核身份", "OFF-ops", "release-session-unresolved", "release-writer", "RELEASE_SESSION_UNRESOLVED"],
  ["写者注册簿坏形状", "OFF-ops", "release-session-corrupt-registry", "release-writer", "RELEASE_SESSION_UNRESOLVED"],
  ["写者已映射会话仍用于未结派单", "OFF-ops", "release-session-in-use", "release-writer", "RELEASE_SESSION_IN_USE"],
  ["写者冻结期望会话仍用于未结派单", "OFF-ops", "release-session-in-use-frozen", "release-writer", "RELEASE_SESSION_IN_USE"],
  ["续派不合资格结清", "OFF-ops", "abort-continuation", "dispatch-abort", "ABORT_NOT_ELIGIBLE"],
  ["人门返工不合资格结清", "OFF-ops", "abort-human-rework", "dispatch-abort", "ABORT_NOT_ELIGIBLE"],
  ["产品拒绝已结清键登记", "OFF-deliver-review", "aborted-key-no-member", "deliver", "INTAKE_REJECTED"],
  ["作废键映射", "OFF-ops", "map-retired-key", "agent-map", "DISPATCH_SUPERSEDED"],
  ["旧四追加键", "OFF-open-intent", "legacy-amend-four-append", "decide"],
  ["真实未解析包档位", "OFF-plan-roles", "tier-unresolved", "plan", "PLAN_MODEL_UNRESOLVED"],
  ["配置坏 mappings", "OFF-plan-roles", "roles-bad-mappings", "roles", "AGENTS_STATE_CORRUPT"],
  ["配置缺注册簿后合法解析", "OFF-plan-roles", "roles-missing-registry", "roles"],
  ["换模保留会话", "OFF-plan-roles", "model-switch-keep-session", "decide"],
  ["换模新会话", "OFF-plan-roles", "model-switch-retire-and-recreate", "decide"],
  ["换模回滚", "OFF-plan-roles", "model-switch-rollback-model", "decide"],
  ["配置故障严格根帮助", "OFF-native", "strict-root-help-forms", "tw", "TW_DSH_CONFIG_UNRESOLVED"],
  ["冷恢复有原收单增量", "OFF-native", "cold-resume-incremental", "tw-dispatch"],
  ["冷恢复无原收单全量", "OFF-native", "cold-resume-full", "tw-dispatch"],
  ["冷异主拒接管", "OFF-native", "cold-foreign-parent", "tw-dispatch"],
  ["全部已真实报告的重验 recover", "OFF-native", "all-reported-recover", "tw-dispatch"],
  ["历史文本恢复", "OFF-restore-refresh", "restore-legacy-text", "restore"],
  ["当前目标为目录的恢复拒绝", "OFF-restore-refresh", "restore-target-directory", "restore", "USAGE"],
  ["陈旧索引只读重建", "OFF-restore-refresh", "stale-index-list", "restore"],
  ["归档跨目录同名原始字节", "OFF-ops", "archive-original-bytes-distinct-full-paths", "archive"],
  ["真实缺坏及未知档位", "OFF-ops", "models-distinct-unresolved-and-unknown", "models"],
  ["旧无ID路由和不相关行保全", "OFF-route", "legacy-single-row-other-route-preserved", "route"]
].map(([branch,group,variant,command,code])=>Object.freeze({branch,group,variant,command,...(code?{code}:{}),source:"fixture"})))

