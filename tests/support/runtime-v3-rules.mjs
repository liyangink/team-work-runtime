import { fileURLToPath } from "node:url"
const repoRoot=path.resolve(fileURLToPath(new URL("../../",import.meta.url)))
import {fixtureTexts,rawPublicTw} from "./v3-fixtures.mjs"
import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 规则库测试：runtime-v3/rules.mjs 的解析与合成（三标题、来源顺序、场景隔离、三层合并、读失败、
// 无缓存、锁定契约），以及 cli.mjs 的接线——派单卡段序与来源、成员卡单块业务正文、Lead 按时点反吐、
// 场景/角色规则到达与 clarity 同源短段。
// 夹具全部落在临时目录：包内层用 packageRoot 注入、用户层用 userRulesRoot 注入、项目层用 projectRoot 注入，
// 不依赖也不修改仓库真实的 team-work/rules/ 与真实主目录。
import assert from "node:assert/strict"
import fsPromises, { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { mock } from "node:test"

import { resolveMemberRules, resolveLeadRules, resolveLeadGeneralRules, composeMemberRules, lockedWorkflowContract, requiredClarityText, shortReviewClarityText, createClarityGuidanceReader, splitDecisionRules } from "../../runtime-v3/rules.mjs"
import { autoCaller, caller, makeProject, openTask, prepareIntake } from "./v3-fixtures.mjs"

async function makeRoot(t) {
  const root = await mkdtemp(path.join(tmpdir(), "tw-rules-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

// 直接把内容写到 root 下指定相对路径（用户公共层夹具：该目录本身就是规则根）
async function writeAt(root, relative, text) {
  const file = path.join(root, ...relative.split("/"))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text, "utf8")
  return file
}

// 两棵规则树分开构造，避免项目规则误放到出厂模板位置。
function writePackageRule(root, relative, text) {
  return writeAt(root, "team-work/rules/" + relative, text)
}

function writeProjectRule(root, relative, text) {
  return writeAt(root, ".team-work/rules/" + relative, text)
}

// 完整 teamScene 集合的事实来源：工作流定义 stages[].teamScene
async function writeDefinition(root, scenes) {
  const file = path.join(root, "workflow", "definitions", "engineering.json")
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ stages: scenes.map((teamScene) => ({ teamScene })) }), "utf8")
  return file
}

// 测试默认禁用用户公共层（显式 null），保证断言不受真实 ~/.team-work/rules 影响。
const resolveMember = (options = {}) => resolveMemberRules({ userRulesRoot: null, ...options })
const resolveLead = (options = {}) => resolveLeadRules({ userRulesRoot: null, ...options })

function pairs(rules) {
  return rules.map((rule) => rule.source + ":" + rule.name)
}

function composeLines(...lines) {
  return lines.join("\n")
}

// ---- 以下为 cli.mjs 接线与卡片形态的集成用例（原 runtime-v3-guidance.test.mjs 合入）----
// 用户公共规则隔离：HOME 指到临时目录，本文件的派发只读该目录下的 ~/.team-work/rules
const FAKE_HOME = await mkdtemp(path.join(tmpdir(), "tw-rules-home-"))
process.env.HOME = FAKE_HOME
const USER_RULES = path.join(FAKE_HOME, ".team-work", "rules")

// 完整 teamScene 集合：工作流定义是场景文件分类的权威来源。
// 夹具声明全部场景键，才能稳定验证"场景文只进同名场景的派单"。
const SCENES = ["research", "design", "design-review", "spec", "spec-review", "implementation", "test", "code-review", "e2e", "finish"]
const SCENE_WORKFLOW = {
  terminalStages: ["finish"],
  gates: [],
  stages: SCENES.map((scene) => ({ id: scene, label: scene, outputs: [scene], teamScene: scene })),
  edges: SCENES.slice(0, -1).map((scene, index) => ({ from: scene, to: SCENES[index + 1], outcome: "pass" })),
}
const SCENE_POLICY = {
  maxAutonomousRounds: 3,
  costWeights: { junior: 1, senior: 10, expert: 50 },
  riskTiers: { critical: "expert", high: "senior" },
  scenes: Object.fromEntries(SCENES.map((scene) => [scene, {}])),
}

function assertBaseline(prompt, facts) {
  for (const fact of facts) assert.equal(prompt.split(fact).length - 1, 1, "验收事实恰好出现一次：" + fact)
}

async function writeRules(root, rulesRoot, files) {
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, ...rulesRoot.split("/"), ...relative.split("/"))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, text, "utf8")
  }
}

const writeProjectRules = (root, files) => writeRules(root, ".team-work/rules", files)
const writeUserRules = (files) => writeRules(FAKE_HOME, ".team-work/rules", files)
// 同一文件内共享临时 HOME：每个用例先清空用户公共层，避免上一个用例写下的规则泄漏到下一个。
const resetUserRules = () => rm(USER_RULES, { recursive: true, force: true })

function positions(prompt, needles) {
  return needles.map((needle) => {
    const index = prompt.indexOf(needle)
    assert.ok(index >= 0, "卡片缺少：" + needle)
    return index
  })
}

function assertAscending(values, message) {
  assert.deepEqual([...values].sort((a, b) => a - b), values, message)
}

export { FAKE_HOME, SCENES, SCENE_POLICY, SCENE_WORKFLOW, USER_RULES, assert, assertAscending, assertBaseline, autoCaller, caller, cardView, composeLines, composeMemberRules, createClarityGuidanceReader, decisionView, fileURLToPath, fixtureTexts, fsPromises, lockedWorkflowContract, makeProject, makeRoot, mkdir, mkdtemp, mock, openTask, pairs, path, positions, prepareIntake, rawPublicTw, readFile, repoRoot, requiredClarityText, resetUserRules, resolveLead, resolveLeadGeneralRules, resolveLeadRules, resolveMember, resolveMemberRules, rm, roleModel, shortReviewClarityText, splitDecisionRules, syncBuiltinESMExports, test, tmpdir, writeAt, writeDefinition, writeFile, writePackageRule, writeProjectRule, writeProjectRules, writeRules, writeUserRules }
