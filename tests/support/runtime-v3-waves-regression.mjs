import {fixtureTexts,rawPublicTw} from "./v3-fixtures.mjs"
import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// v3.4 波身份与恢复回归（docs/wave-identity-recovery-plan.md §5 验收表第 1-14 行，第 15 行真实 DSH 复验由用户实机执行）
// 覆盖：台账 V3-E2E-01~04 确定性复现（在途幂等 / 身份链 / 轮次分叉 / 旧派单冒充）+
// F5 人工门返工结构因果（blocked/僵局/多包混合）+ F6 双形态（等待期重签 / 二次 accept 不成环）+
// F7 报告 ver + F8 d 前缀命名 + 历史波次只读切换 + F3 retire + 五类鲁棒性。
// 断言全部基于已核验的实现行为（实施前以探针脚本在临时目录实测各关键流），不臆造形状。
// run 只读化（docs/dsh-dispatch-tool-plan.md §7）迁移：推进类 run 调用（派单/签卡/流转/完成）已机械迁移为 dispatch-plan；只读场景（wait-inflight 在途重建、已签待决卡重渲染、completed 幂等/归档摘要）保留 run。
import test from "node:test"
import assert from "node:assert/strict"
import { writeFile, readFile, mkdir, rm } from "node:fs/promises"
import path from "node:path"

import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { loadTask, projectReportsFromJournal } from "../../runtime-v3/store.mjs"
import { deriveTask } from "../../runtime-v3/derive.mjs"
import { stageProjection, reportEvidence } from "../../runtime-v3/domain/evidence.mjs"
import { packageLives } from "../../runtime-v3/domain/keyseal.mjs"
import { projectRounds, inflightBatch, supersededKeys, effectiveBlockedSet } from "../../runtime-v3/waves.mjs"
import { makeProject, autoCaller, openTask, asLegacyTask, seedConvergedStage, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"

// dispatch-plan 需要完整三档调用快照。
process.env.TW_DSH_CONFIG = JSON.stringify({
  "entryId": "team-work-dsh",
  "profile": "fixture-profile",
  "tiers": {
    "junior": {
      "provider": "wv-junior",
      "model": "wv-junior"
    },
    "senior": {
      "provider": "wv-senior",
      "model": "wv-senior"
    },
    "expert": {
      "provider": "wv-expert",
      "model": "wv-expert"
    }
  }
})

const KEY_RE = /^d\d+-[0-9a-f]{6}$/
const VERDICT = { outcome: "accept", rationale: "r", confidence: "high", recommendedAction: "a" }
const PKGS2 = JSON.stringify([
  { id: "store", writable: ["S.md:code-review"], done: ["d"], dependsOn: [] },
  { id: "intake", writable: ["I.md:code-review"], done: ["d"], dependsOn: [] },
])

// 交付文件并按给定摘要登记（摘要进入 payload digest，同摘要同内容重交 = 幂等）
async function deliverContent(call, root, name, key, file, content, summary = "s") {
  await writeFile(path.join(root, file), content, "utf8")
  return call(["deliver", "--task", name, "--key", key, "--outcome", "delivered", "--summary", summary, "--paths", file])
}

async function reviewAccept(call, name, key, verdict = null) {
  return call(["review", "--task", name, "--key", key, ...(verdict?["--verdict",typeof verdict==='string'?verdict:verdict.outcome]:["--recommendation","accept"]), "--summary",verdict?.rationale??"s"])
}

export { FIX_POLICY, FIX_WORKFLOW, KEY_RE, PKGS2, VERDICT, asLegacyTask, assert, autoCaller, cardView, decisionView, deliverContent, deriveTask, effectiveBlockedSet, fixtureTexts, inflightBatch, loadTask, makeProject, mkdir, openTask, packageLives, path, projectReportsFromJournal, projectRounds, rawPublicTw, readFile, reportEvidence, reviewAccept, rm, roleModel, seedConvergedStage, stageProjection, supersededKeys, test, tw, writeFile }
