import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// 规则库惰性读取量化测试（P3-5 的接线版）：成员规则只在"真正派发"与"在途重建"分支内解析，
// Lead 规则只在呈现时点按 kind 读取——非派发、非呈现路径零规则 I/O。
//
// 量化方法：项目规则层放"损坏"条目（同名目录，readFile 抛 EISDIR），resolveMemberRules /
// resolveLeadRules 读到它时恰好打 1 条 stderr 警告（rules.mjs 的 readRuleFile 项目层诊断）。
// 两个通道用不同目标文件分别计数，互不干扰：
//   成员通道：.team-work/rules/common/index.md 损坏 → 警告数 = 成员规则解析次数；
//   Lead 通道：.team-work/rules/lead/<kind>/index.md 损坏 → 警告数 = 该时点 Lead 规则读取次数。
// 优化前（无条件提前加载）每条路径都付 1 次调用；优化后只在派发/重建/呈现时点付 1 次。
import assert from "node:assert/strict"
import { mkdir, writeFile, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { mock } from "node:test"

import { createClarityGuidanceReader, resolveLeadRules } from "../../runtime-v3/rules.mjs"
import { autoCaller, caller, makeProject, openTask, openTaskRaw, rawPublicTw } from "./v3-fixtures.mjs"

// 用户公共规则隔离：HOME 指向临时目录，派单只读空的 ~/.team-work/rules，不读开发机真实用户规则。
process.env.HOME = await mkdtemp(path.join(tmpdir(), "tw-lazy-home-"))

// 完整 workflow 模式（入口 research，无 core 场景）：research → implementation → finish
const FLOW_WORKFLOW = {
  terminalStages: ["finish"],
  gates: [],
  stages: [
    { id: "research", label: "调研", outputs: [], teamScene: "research" },
    { id: "implementation", label: "实施", outputs: ["source"], teamScene: "implementation" },
    { id: "finish", label: "收尾", outputs: [], teamScene: "finish" },
  ],
  edges: [
    { from: "research", to: "implementation", outcome: "pass" },
    { from: "implementation", to: "finish", outcome: "pass" },
  ],
}
const FLOW_POLICY = {
  maxAutonomousRounds: 3,
  costWeights: { junior: 1, senior: 10, expert: 50 },
  riskTiers: { critical: "expert", high: "senior" },
  scenes: { research: {}, implementation: {}, finish: {} },
}

// 通过中间阶段介入的工作流（through-stage 任务，升档审批与热变测试用）
const IMPL_WORKFLOW = {
  terminalStages: ["finish"],
  gates: [],
  stages: [
    { id: "implementation", label: "实施", outputs: ["source"], teamScene: "implementation" },
    { id: "test", label: "测试", outputs: ["test-code"], teamScene: "test" },
    { id: "finish", label: "收尾", outputs: [], teamScene: "finish" },
  ],
  edges: [
    { from: "implementation", to: "test", outcome: "pass" },
    { from: "test", to: "finish", outcome: "pass" },
  ],
}
const IMPL_POLICY = FLOW_POLICY

async function writeRule(projectRoot, relative, text) {
  const file = path.join(projectRoot, ".team-work", "rules", ...relative.split("/"))
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, text, "utf8")
}

// 成员通道信号：common/index.md 建成同名目录 → 每次成员规则解析恰好 1 条项目层警告
async function corruptMemberRule(projectRoot) {
  await mkdir(path.join(projectRoot, ".team-work/rules/common/index.md"), { recursive: true })
}

// Lead 通道信号：lead/<kind>/index.md 建成同名目录 → 每次该时点的 Lead 规则读取恰好 1 条警告
async function corruptLeadRule(projectRoot, kind) {
  await mkdir(path.join(projectRoot, ".team-work/rules/lead", kind, "index.md"), { recursive: true })
}

export { FLOW_POLICY, FLOW_WORKFLOW, IMPL_POLICY, IMPL_WORKFLOW, assert, autoCaller, caller, cardView, corruptLeadRule, corruptMemberRule, createClarityGuidanceReader, decisionView, makeProject, mkdir, mkdtemp, mock, openTask, openTaskRaw, path, rawPublicTw, readFile, resolveLeadRules, rm, roleModel, test, tmpdir, writeFile, writeRule }
