import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const DEFAULT_SKILL_PATH = fileURLToPath(new URL("../agy/skills/team-work/SKILL.md", import.meta.url))
export const DSH_SKILL_NAME = "team-work"

/**
 * 向 DSH 宿主注册内置 v4 team-work Skill（严格传入 DSH 宿主要求的 source 与 resourceBase 字段）。
 */
export async function registerDshSkill(ctx, { skillPath = DEFAULT_SKILL_PATH, logger = ctx?.logger } = {}) {
  const skills = typeof ctx?.get === "function" ? ctx.get("skills") : ctx?.skills
  if (!skills || (typeof skills.register !== "function" && typeof skills.add !== "function")) {
    logger?.warn?.("team-work-dsh: skills 服务不可用，跳过内置 v4 skill 注册")
    return () => {}
  }

  let content
  try {
    content = await readFile(skillPath, "utf8")
  } catch (err) {
    logger?.warn?.(`team-work-dsh: 无法读取 v4 skill (${path.basename(skillPath)})：${String(err?.message ?? err)}`)
    return () => {}
  }

  const descriptor = {
    name: DSH_SKILL_NAME,
    description: "Team-Work Runtime v4 多智能体编排与工位协作工作法（3+1 原生工具链）。",
    source: "team-work-runtime",
    content,
    resourceBase: { kind: "directory", path: path.dirname(skillPath) },
  }

  const disposer = typeof skills.register === "function" ? await skills.register(descriptor) : await skills.add(descriptor)
  return typeof disposer === "function" ? disposer : () => {}
}
