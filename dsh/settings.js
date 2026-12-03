import z from "@deepseek-ai/schemastery"
import { nativeDescription } from "../runtime-v3/help/content.mjs"

export const SETTINGS_NS = "team-work-dsh"
export const TIER_NAMES = Object.freeze(["junior", "senior", "expert"])
// 档位说明只描述用途，不做成本/能力价值判断（成本机制已收敛到 default.json 与任务级 roles）。
export const TIER_DESCRIPTIONS = Object.freeze({ junior: "基础档：常规作业与只读探索。", senior: "进阶档：常规开发与复核。", expert: "高推理档：疑难设计与技术裁决。" })

// 直接校验辅助函数不进入宿主表单 schema；表单必须能经二次 JSON 序列化。
function validateTierValue(tiers) {
  const fail = (message) => { throw new TypeError("team-work-dsh tiers 无效：" + message) }
  const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  const string = (value) => typeof value === "string" && value.trim().length > 0
  const names = ["junior", "senior", "expert"]
  if (!object(tiers)) fail("tiers 必须是对象")
  if (Object.keys(tiers).length === 0) return tiers
  if (Object.keys(tiers).some((name) => !names.includes(name))) fail("存在未知档位")
  for (const name of names) {
    if (!Object.hasOwn(tiers, name)) fail("开始配置后必须同时包含三档")
    const candidates = Array.isArray(tiers[name]) ? tiers[name] : [tiers[name]]
    if (!candidates.length) fail(name + " 候选不能为空")
    for (const item of candidates) {
      if (!object(item) || !string(item.provider) || !string(item.model)) fail(name + " 的 provider/model 必填")
      if (Object.keys(item).some((key) => !["provider", "model", "effort", "family"].includes(key))) fail(name + " 候选存在未知字段")
      for (const key of ["effort", "family"]) if (item[key] !== undefined && !string(item[key])) fail(name + "." + key + " 必须是非空字符串")
    }
  }
  return tiers
}

export function validateTiers(value) { validateTierValue(value?.tiers ?? {}) }
const nonEmpty = () => z.string().min(1).pattern(/\S/)
// intersect 内 dict 按 strict 模式跳过 sKey 不匹配的键；只匹配未知键，再由 never 拒绝其值。
const candidate = z.intersect([
  z.object({ provider: nonEmpty().required(), model: nonEmpty().required(), effort: nonEmpty(), family: nonEmpty() }),
  z.dict(z.never().required(), z.string().pattern(/^(?!(?:provider|model|effort|family)$)/)),
])
const tier = (name) => z.union([candidate, z.array(candidate).min(1)]).required().description(TIER_DESCRIPTIONS[name])
const completeTiers = z.intersect([
  z.object({ junior: tier("junior"), senior: tier("senior"), expert: tier("expert") }),
  z.dict(z.never().required(), z.string().pattern(/^(?!(?:junior|senior|expert)$)/)),
])
export const Config = z.object({
  tiers: z.union([z.dict(z.never().required()), completeTiers]).default({}).volatile().description("当前 profile 的团队档位；开始配置后须三档齐全。"),
})

export function readDshConfigSnapshot(ctx, config = {}) {
  const tiers = typeof config.tiers?.get === "function" ? config.tiers.get() : config.tiers ?? {}
  let profileContext
  try { profileContext = typeof ctx?.get === "function" ? ctx.get("profileContext") : ctx?.profileContext } catch {}
  return { tiers: structuredClone(tiers), entryId: SETTINGS_NS, profile: typeof profileContext?.name === "string" && profileContext.name.trim() ? profileContext.name : "unresolved" }
}

export function decisionTableText() {
  // 固定包内文案，不经可定制规则选择器；缺资源时由帮助模块保留安全底线。
  return nativeDescription("system").description
}

export function systemPromptSection(_ctx, _config) {
  return { name: "team-work-dsh:delegation", order: 150, text: () => decisionTableText() }
}
