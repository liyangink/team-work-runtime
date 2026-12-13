import { lstat, readFile, realpath } from "node:fs/promises"
import path from "node:path"

import { StoreError } from "./fs-atomic.mjs"
import { insideRoot, normalizeProjectPath, rejectSymlinkSegments } from "./path-guard.mjs"

const SECTION_TITLES = Object.freeze(["规范", "红线", "建议"])
const SECTION_HEADING = /^##\s+(规范|红线|建议)\s*$/
const ANY_HEADING = /^#{1,6}\s+/

function normalizeLineEndings(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n")
}

async function readOptionalRuleFile(baseDir, segments, { readFileFn }) {
  if (typeof baseDir !== "string" || !baseDir.trim()) {
    return { state: "missing", text: "", file: null }
  }
  const unresolvedRoot = path.resolve(baseDir)
  let root
  try {
    const rootStat = await lstat(unresolvedRoot)
    if (rootStat.isSymbolicLink()) {
      throw new StoreError("RULE_PATH_ESCAPE", `规则根目录不能为符号链接：${baseDir}`)
    }
    root = await realpath(unresolvedRoot)
  } catch (error) {
    if (error instanceof StoreError) throw error
    if (error?.code === "ENOENT") return { state: "missing", text: "", file: null }
    return { state: "failed", text: "", file: unresolvedRoot, error: error?.message ?? String(error) }
  }

  const target = path.resolve(root, ...segments)
  if (!insideRoot(root, target)) {
    throw new StoreError("RULE_PATH_ESCAPE", `规则路径越出根目录：${segments.join("/")}`)
  }

  if (readFileFn === readFile) {
    try {
      await rejectSymlinkSegments(root, target, segments.join("/"))
    } catch (error) {
      if (error?.code === "ENOENT") return { state: "missing", text: "", file: target }
      if (error instanceof StoreError && error.code === "ARTIFACT_PATH_ESCAPE") {
        throw new StoreError("RULE_PATH_ESCAPE", error.message)
      }
      return { state: "failed", text: "", file: target, error: error?.message ?? String(error) }
    }
  }

  try {
    const raw = await readFileFn(target, "utf8")
    return { state: "ok", text: normalizeLineEndings(raw), file: target }
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { state: "missing", text: "", file: target }
    }
    return { state: "failed", text: "", file: target, error: error?.message ?? String(error) }
  }
}

/**
 * 解析规则正文中的 `## 规范` / `## 红线` / `## 建议` 三段内容，保留各段原始列表结构。
 */
export function parseRuleSections(text) {
  const sections = { 规范: "", 红线: "", 建议: "" }
  if (!text) return sections
  let current = null
  let buffer = []
  const flush = () => {
    if (current) {
      const body = buffer.join("\n").trim()
      if (body) {
        sections[current] = sections[current] ? `${sections[current]}\n\n${body}` : body
      }
    }
    buffer = []
  }
  for (const line of normalizeLineEndings(text).split("\n")) {
    const heading = SECTION_HEADING.exec(line)
    if (heading) {
      flush()
      current = heading[1]
      continue
    }
    if (ANY_HEADING.test(line)) {
      flush()
      current = null
      continue
    }
    buffer.push(line)
  }
  flush()
  return sections
}

/**
 * 按“用户全局目录优先（含空文件覆盖）-> 缺失/失败回退出厂规则 -> 项目根追加”合并同一相对路径规则。
 */
export async function readMergedRuleText({
  userRulesDir = null,
  packageRulesDir = null,
  projectRulesDir = null,
  relativePath,
  readFileFn = readFile,
} = {}) {
  const normalized = normalizeProjectPath(relativePath, { allowDirectory: false, allowControl: true })
  if (normalized === null) {
    throw new StoreError("RULE_PATH_ESCAPE", `规则相对路径非法：${String(relativePath)}`)
  }
  const segments = normalized.split("/")

  const userRes = await readOptionalRuleFile(userRulesDir, segments, { readFileFn })
  let baselineLayer = null
  let baselineText = ""
  let packageRes = { state: "skipped", text: "", file: null }

  if (userRes.state === "ok") {
    baselineLayer = "user"
    baselineText = userRes.text
  } else {
    packageRes = await readOptionalRuleFile(packageRulesDir, segments, { readFileFn })
    if (packageRes.state === "ok") {
      baselineLayer = "package"
      baselineText = packageRes.text
    }
  }

  const projectRes = await readOptionalRuleFile(projectRulesDir, segments, { readFileFn })
  const merged = [baselineText, projectRes.state === "ok" ? projectRes.text : ""]
    .filter((chunk) => chunk !== "")
    .join("\n\n")

  const sections = parseRuleSections(merged)
  const hasAnySection = SECTION_TITLES.some((title) => sections[title] !== "")

  return {
    relativePath: normalized,
    text: merged,
    sections,
    hasAnySection,
    baselineLayer,
    userState: userRes.state,
    packageState: packageRes.state,
    projectState: projectRes.state,
  }
}
