// pricing.mjs — 评测基准模型的官方公开 API 计费规则（单位：USD / 1M Tokens，2026-12 核验更新）
// 依据宿主 @deepseek-ai/dsh-llm-pi-ai 与 @deepseek-ai/dsh-llm-deepseek 语义：
// usage.inputTokens 已扣除 cacheReadTokens 与 cacheWriteTokens（即纯未命中输入），
// usage.outputTokens 已包含思维链 reasoningTokens，按字段直乘单价不会重复计费。

// 2026-12 核验：deepseek-flash（现路由 DeepSeek-V4.1-Flash-1214）官方单价与历史（2026-10）完全一致
const DEEPSEEK_FLASH_PRICING = Object.freeze({
  tier: "junior",
  input: 0.30,
  cacheRead: 0.006,
  cacheWrite: 0.00,
  output: 1.20,
  offPeak: Object.freeze({
    input: 0.15,
    cacheRead: 0.003,
    cacheWrite: 0.00,
    output: 0.60,
  }),
})

export const MODEL_PRICING_PER_1M = Object.freeze({
  "deepseek-flash": DEEPSEEK_FLASH_PRICING,
  // 截至 2026-12 尚未正式发布独立版，当前底层路由与 deepseek-flash 为同一模型，按同价计费。
  "deepseek-v4-pro": DEEPSEEK_FLASH_PRICING,
  // 2026-12 核验：Z.AI GLM-5.3（1M 上下文无附加费）官方单价与历史完全一致
  "glm-5.3": Object.freeze({
    tier: "senior",
    input: 1.40,
    cacheRead: 0.26,
    cacheWrite: 0.00,
    output: 4.40,
  }),
  // 2026-12 公开定价：总输入超过 272K 时整笔请求切换长上下文档。
  "gpt-6.1-terra": Object.freeze({
    tier: "senior",
    input: 1.00,
    cacheRead: 0.05,
    cacheWrite: 1.25,
    output: 5.00,
    longContextThreshold: 272_000,
    longContext: Object.freeze({
      input: 2.00,
      cacheRead: 0.10,
      cacheWrite: 2.50,
      output: 7.50,
    }),
  }),
  // 保留历史对照条目
  "gpt-6.1-sol": Object.freeze({
    tier: "expert",
    input: 2.00,
    cacheRead: 0.10,
    cacheWrite: 2.50,
    output: 10.00,
  }),
  // 2026-12 新增：v4 Expert 工位模型 GPT-6.2-Sol（<=272K 标准档与 gpt-6.1-sol 一致；>272K 全请求切换长上下文阶梯）
  "gpt-6.2-sol": Object.freeze({
    tier: "expert",
    input: 2.00,
    cacheRead: 0.10,
    cacheWrite: 2.50,
    output: 10.00,
    longContextThreshold: 272_000,
    longContext: Object.freeze({
      input: 4.00,
      cacheRead: 0.20,
      cacheWrite: 5.00,
      output: 15.00,
    }),
  }),
  // 2026-12 公开定价：总输入超过 272K 时整笔请求切换长上下文档。
  "gpt-6.3-astra": Object.freeze({
    tier: "ceiling",
    input: 8.00,
    cacheRead: 0.40,
    cacheWrite: 10.00,
    output: 40.00,
    longContextThreshold: 272_000,
    longContext: Object.freeze({
      input: 16.00,
      cacheRead: 0.80,
      cacheWrite: 20.00,
      output: 60.00,
    }),
  }),
  // 保留历史天花板对照条目
  "claude-opus-5-5": Object.freeze({
    tier: "ceiling",
    input: 4.00,
    cacheRead: 0.20,
    cacheWrite: 5.00,
    output: 20.00,
  }),
})

export function calculateUsageCostUsd(model, usage = {}, { useOffPeak = false } = {}) {
  const spec = MODEL_PRICING_PER_1M[model]
  if (!spec) {
    const err = new Error(`未知或未配置单价的模型 ID：${String(model)}；请在 evals/benchmark-v4/pricing.mjs 中补充官方单价`)
    err.code = "PRICING_MODEL_UNRESOLVED"
    throw err
  }
  const checkNonNeg = (v, name) => {
    const n = Number(v ?? 0)
    if (!Number.isFinite(n) || n < 0) throw new RangeError(`非法 Token 计数 ${name}=${String(v)}：必须为非负有限数`)
    return n
  }
  const inputTokens = checkNonNeg(usage.inputTokens, "inputTokens")
  const cacheReadTokens = checkNonNeg(usage.cacheReadTokens, "cacheReadTokens")
  const cacheWriteTokens = checkNonNeg(usage.cacheWriteTokens, "cacheWriteTokens")
  const outputTokens = checkNonNeg(usage.outputTokens, "outputTokens")

  const totalInputTokens = inputTokens + cacheReadTokens + cacheWriteTokens
  const longContextApplied = Boolean(
    spec.longContextThreshold && spec.longContext && totalInputTokens > spec.longContextThreshold,
  )
  const rate = longContextApplied ? spec.longContext : (useOffPeak && spec.offPeak ? spec.offPeak : spec)

  const costUsd = (
    inputTokens * rate.input +
    cacheReadTokens * rate.cacheRead +
    cacheWriteTokens * rate.cacheWrite +
    outputTokens * rate.output
  ) / 1e6

  return {
    model,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens: totalInputTokens + outputTokens,
    longContextApplied,
    costUsd,
  }
}
