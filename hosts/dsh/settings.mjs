import z from "@deepseek-ai/schemastery"
import { StoreError } from "../../core/fs-atomic.mjs"
import { STATION_KEYS, validateStationsConfig } from "../../transport/runner.mjs"

export const SETTINGS_NS = "team-work-dsh"
export { STATION_KEYS }

export const STATION_DESCRIPTIONS = Object.freeze({
  scout: "探索工位：只读源码检索、资料核查与前置调研。",
  architect: "设计工位：架构划分、数据结构与接口契约设计。",
  builder: "实施工位：编码实现、接口集成与本地测试验证。",
  reviewer: "审查工位：独立非作者视角核验规范与设计对齐度（P0/P1/P2 分级）。",
  expert: "专家工位：高风险设计、并发/安全边界裁决与分歧收口。",
  default: "默认兜底工位：供 scout/architect/builder 在未单独配置时继承。",
})

const nonEmpty = () => z.string().min(1).pattern(/\S/)
const dshProvider = () => z.string().min(1).pattern(/^(?!agy$)\S+$/i)
const candidateSchema = z.intersect([
  z.object({
    provider: dshProvider().required(),
    model: nonEmpty().required(),
    effort: nonEmpty(),
    family: nonEmpty(),
  }),
  z.dict(z.never().required(), z.string().pattern(/^(?!(?:provider|model|effort|family)$)/)),
])

const stationSlot = (key) =>
  z.union([candidateSchema, z.array(candidateSchema).min(1)]).description(STATION_DESCRIPTIONS[key])

const stationsObject = z.intersect([
  z.object({
    scout: stationSlot("scout"),
    architect: stationSlot("architect"),
    builder: stationSlot("builder"),
    reviewer: stationSlot("reviewer"),
    expert: stationSlot("expert"),
    default: stationSlot("default"),
  }),
  z.dict(z.never().required(), z.string().pattern(/^(?!(?:scout|architect|builder|reviewer|expert|default)$)/)),
])

export const Config = z.object({
  stations: stationsObject
    .default({})
    .volatile()
    .description("当前 profile 的 6 工位模型花名册（scout/architect/builder/reviewer/expert/default）。"),
})

/**
 * 读取并严格校验当前 DSH profile 的 stations 快照（不读取旧 tiers 或项目本地文件）。
 */
export function readDshStationsSnapshot(ctx, config = {}) {
  let ctxStations
  try {
    const cfgSvc = typeof ctx?.get === "function" ? ctx.get("config") : ctx?.config
    ctxStations = cfgSvc?.stations
  } catch {
    ctxStations = undefined
  }
  const rawStations =
    ctxStations !== undefined
      ? ctxStations
      : typeof config?.stations?.get === "function"
        ? config.stations.get()
        : (config?.stations ?? {})
  if (!rawStations || typeof rawStations !== "object" || Array.isArray(rawStations)) {
    throw new StoreError("CONFIG_CORRUPT", "team-work-dsh stations 配置必须是 JSON 对象")
  }
  return validateStationsConfig(rawStations, {
    runnerId: "dsh-local",
    forbidProviderAgy: true,
    errorCode: "CONFIG_CORRUPT",
  })
}

export function renderDshSystemPromptSection() {
  return {
    name: "team-work-dsh:v4-workflow",
    order: 150,
    text: () =>
      [
        "已加载 Team-Work Runtime v4 原生工作流工具：",
        "- Lead 仅使用 `tw-board`（查在线模型、任务列表、Markdown 拓扑看板与外置报告）、`tw-unit`（动态增改结案/作废包）与 `tw-dispatch`（派单实施、独立非作者审查/专家终审、stop 撤权、unlock 核验解锁）。",
        "- 成员统一使用 `tw-submit` 提交交付或审查结果（严禁绕过写入范围或自审自己写过的包）。",
        "- 只读探索、需求探讨与临时并行辅助请直接使用宿主原生 subagent 工具，避免为琐碎对话建单。",
      ].join("\n"),
  }
}
