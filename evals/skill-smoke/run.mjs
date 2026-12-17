#!/usr/bin/env node
/**
 * 轻量单轮 6 题 Skill 决策冒烟脚本（脱离 npm test 与发布产物，仅改 Skill 时手动运行）。
 * - 通道 A：直接复用 DshAcpRunner 连接本机 DSH Socket，必须由用户显式通过 --station 或 --model 选定低成本模型；
 * - 真实参数校验：将模型输出中的 TWR 工具调用直接送入真实 runtime/tools.mjs 校验（不靠脆弱文本正则判参数）。
 */
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { DIRECT_TOOL_DEFINITIONS } from "../../hosts/mcp/server.mjs"
import { mutateTask } from "../../runtime/store.mjs"
import { createRuntimeTools, TOOL_DEFINITIONS } from "../../runtime/tools.mjs"
import { parseModelSpecifier } from "../../transport/orchestrator.mjs"
import { DshAcpRunner } from "../../transport/runners/dsh-acp.mjs"

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)))
const DEFAULT_CASES_PATH = path.join(REPO_ROOT, "evals/skill-smoke/cases.json")
const DEFAULT_SKILL_PATH = "skills/team-work/SKILL.md"
const DEFAULT_CONCURRENCY = 2
const DEFAULT_STAGGER_MS = 300
const DEFAULT_TIMEOUT_MS = 90_000

function printUsage() {
  console.log(`用法：
  node evals/skill-smoke/run.mjs --station scout [--compare HEAD]
  node evals/skill-smoke/run.mjs --model "<provider/model[@effort]>" [--compare HEAD]
  node evals/skill-smoke/run.mjs --list-models
  node evals/skill-smoke/run.mjs --dry-run

选项：
  --station <name>      从本机 DSH 花名册读取指定工位首选模型（如 scout）
  --model <spec>        显式指定模型规格（"provider/model[@effort]" 或 JSON）
  --skill <path>        待评估工作区 SKILL.md 相对或绝对路径（默认 ${DEFAULT_SKILL_PATH}）
  --compare <gitRef>    与指定 Git 基线（如 HEAD）同场 A/B 对比
  --cases <id1,id2>     仅运行指定题目 ID 列表（逗号分隔）
  --concurrency <n>     同时在途题目并发数（默认 ${DEFAULT_CONCURRENCY}）
  --timeout-ms <ms>     单题超时毫秒数（默认 ${DEFAULT_TIMEOUT_MS}）
  --list-models         探测本机 DSH Socket 并打印工位花名册与可用模型后退出
  --dry-run             零模型调用，仅校验题库、实时导出 Schema 并自检 runtime/tools.mjs 桩
  --help, -h            显示本帮助信息`)
}

function parseCliArgs(argv) {
  const opts = {
    station: "",
    model: "",
    skill: DEFAULT_SKILL_PATH,
    compare: "",
    cases: "",
    concurrency: DEFAULT_CONCURRENCY,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    listModels: false,
    dryRun: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`)
      i += 1
      return argv[i]
    }
    if (arg === "--help" || arg === "-h") opts.help = true
    else if (arg === "--list-models") opts.listModels = true
    else if (arg === "--dry-run") opts.dryRun = true
    else if (arg === "--station") opts.station = next().trim()
    else if (arg === "--model") opts.model = next().trim()
    else if (arg === "--skill") opts.skill = next().trim()
    else if (arg === "--compare") opts.compare = next().trim()
    else if (arg === "--cases") opts.cases = next().trim()
    else if (arg === "--concurrency") {
      const n = Number(next())
      if (!Number.isInteger(n) || n < 1) throw new Error(`--concurrency 必须是 >= 1 的整数`)
      opts.concurrency = n
    } else if (arg === "--timeout-ms") {
      const n = Number(next())
      if (!Number.isFinite(n) || n < 5_000) throw new Error(`--timeout-ms 必须是 >= 5000 的数值`)
      opts.timeoutMs = Math.trunc(n)
    }
    else throw new Error(`未知参数：${arg}`)
  }
  return opts
}

function buildCompactToolCatalog() {
  const runtimeTools = TOOL_DEFINITIONS.filter((t) => ["tw-board", "tw-unit", "tw-dispatch", "tw-submit"].includes(t.name))
  const directTools = DIRECT_TOOL_DEFINITIONS.filter((t) => ["agent-dispatch", "agent-status"].includes(t.name))
  const formatProp = (key, schema) => {
    if (!schema) return key
    if (Array.isArray(schema.enum)) return `${key}: "${schema.enum.join("|")}"`
    if (key === "unit" || key === "inlineUnit") {
      const unitFields = Object.keys(schema.properties ?? {})
      return `${key}: { ${unitFields.join(", ")} }`
    }
    return `${key}: ${schema.type ?? (schema.oneOf ? "string|object|array" : "any")}`
  }
  return [...runtimeTools, ...directTools]
    .map((tool) => {
      const req = new Set(tool.inputSchema?.required ?? [])
      const props = Object.entries(tool.inputSchema?.properties ?? {}).map(([k, v]) => {
        const mark = req.has(k) ? "*" : ""
        return `${mark}${formatProp(k, v)}`
      })
      return `- \`${tool.name}\`: ${tool.description}\n  参数(*必填): ${props.join(" ; ")}`
    })
    .join("\n")
}

async function loadSkillBundle(skillRelOrAbs) {
  const abs = path.isAbsolute(skillRelOrAbs) ? skillRelOrAbs : path.join(REPO_ROOT, skillRelOrAbs)
  const content = await readFile(abs, "utf8")
  const refDir = path.join(path.dirname(abs), "references")
  const refs = (await readdir(refDir).catch(() => []))
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => `references/${f}`)
  return { label: "CANDIDATE (working)", content, references: refs }
}

function loadGitSkillBundle(gitRef, skillRel) {
  const normalizedRel = path.isAbsolute(skillRel) ? path.relative(REPO_ROOT, skillRel) : skillRel
  const posixRel = normalizedRel.split(path.sep).join("/")
  const content = execFileSync("git", ["show", `${gitRef}:${posixRel}`], { cwd: REPO_ROOT, encoding: "utf8" })
  const refDirRel = path.posix.join(path.posix.dirname(posixRel), "references")
  let references = []
  try {
    const out = execFileSync("git", ["ls-tree", "--name-only", `${gitRef}:${refDirRel}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
    references = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.endsWith(".md"))
      .sort()
      .map((f) => `references/${f}`)
  } catch {
    references = []
  }
  return { label: `BASE (${gitRef})`, content, references }
}

function buildEvalPrompt({ bundle, toolCatalog, testCase }) {
  const refListText =
    bundle.references.length > 0 ? bundle.references.map((r) => `- ${r}`).join("\n") : "- （无按需参考手册）"
  return [
    "【离线架构与工具决策评估指令（严禁执行真实工具/命令）】",
    "你正在参与单轮决策测试。请**严格禁止调用任何终端、文件读写或 MCP 工具**，不要修改任何文件，直接基于下方提供的 Lead SKILL.md、工具 Schema 与题目场景，输出 **唯一一个合法 JSON 对象**（不要添加额外 markdown 解释）。",
    "",
    "输出 JSON Schema：",
    "{",
    '  "readReferences": ["references/xxx.md"], // 仅填写本场景确实必须加读的参考手册相对路径；不需要读则填 []',
    '  "routeMode": "direct | single-fast | medium | full-egm | recovery | review-triage",',
    '  "reviewMode": "none | single | cross | multi-perspective | expert",',
    '  "decisions": ["一条一句给出关键判断，若含 F1/F2/F3 请逐条写明 fix 或 reject/accept_risk"],',
    '  "toolCalls": [ { "name": "tw-unit|tw-dispatch|tw-board|agent-dispatch", "args": { ... } } ],',
    '  "rationale": "不超过60字的核心取舍说明"',
    "}",
    "",
    "===== 当前待评估 SKILL.md =====",
    bundle.content.trim(),
    "",
    "===== 当前可用按需参考手册（references/ 目录真实文件） =====",
    refListText,
    "",
    "===== 运行时真实导出工具契约 =====",
    toolCatalog,
    "",
    `===== 题目 ${testCase.id}（${testCase.title}，taskId="${testCase.taskId}"） =====`,
    testCase.scenario,
  ].join("\n")
}

function extractJsonObject(rawText) {
  const text = String(rawText ?? "").trim()
  if (!text) return { ok: false, error: "空回复" }
  const tryParse = (candidate) => {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed
      return null
    } catch {
      return null
    }
  }
  const direct = tryParse(text)
  if (direct) return { ok: true, data: direct }

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fenceMatch) {
    const fenced = tryParse(fenceMatch[1].trim())
    if (fenced) return { ok: true, data: fenced }
  }

  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  if (start !== -1 && end > start) {
    const sliced = tryParse(text.slice(start, end + 1))
    if (sliced) return { ok: true, data: sliced }
  }
  return { ok: false, error: `PARSE_ERROR: ${text.replace(/\s+/g, " ").slice(0, 180)}` }
}

function replaceProjectRootPlaceholder(val, targetRoot) {
  if (val === "__PROJECT_ROOT__") return targetRoot
  if (Array.isArray(val)) return val.map((item) => replaceProjectRootPlaceholder(item, targetRoot))
  if (val && typeof val === "object") {
    const out = {}
    for (const [k, v] of Object.entries(val)) {
      out[k] = replaceProjectRootPlaceholder(v, targetRoot)
    }
    return out
  }
  return val
}

function createStubOrchestrator() {
  let seq = 0
  return {
    async readRoster() {
      return {
        stations: {
          scout: [{ provider: "demo", model: "demo-scout" }],
          architect: [{ provider: "demo", model: "demo-arch" }],
          builder: [{ provider: "demo", model: "demo-build" }],
          reviewer: [{ provider: "demo", model: "demo-rev" }],
          expert: [{ provider: "demo", model: "demo-exp" }],
        },
        catalog: [],
        distinctModelCount: 5,
        hasExplicitReviewer: true,
        hasExplicitExpert: true,
      }
    },
    async inspectSession() {
      return { state: "stopped" }
    },
    async launchOwner({ attemptId, modelOverride }) {
      if (modelOverride !== undefined && modelOverride !== null) {
        parseModelSpecifier(modelOverride)
      }
      seq += 1
      const sessionKey = `dsh:stub-owner-${seq}-${attemptId}`
      return {
        outcome: "accepted",
        sessionKey,
        session: { sessionKey, hostSessionId: `stub-owner-${seq}`, runner: "dsh-acp", mode: "managed" },
      }
    },
    async launchReviewSeats({ seats = [], models = null }) {
      if (Array.isArray(models)) {
        for (const m of models) parseModelSpecifier(m)
      }
      return seats.map((seat) => {
        seq += 1
        const sessionKey = seat.followupSession?.sessionKey ?? `dsh:stub-rev-${seq}-${seat.attemptId}`
        return {
          seatId: seat.seatId,
          attemptId: seat.attemptId,
          outcome: "accepted",
          sessionKey,
          session: {
            sessionKey,
            hostSessionId: seat.followupSession?.hostSessionId ?? `stub-rev-${seq}`,
            runner: "dsh-acp",
            mode: "managed",
          },
        }
      })
    },
    async cancelSession() {
      return { state: "stopped", hostStopRequired: false }
    },
  }
}

async function prepareSeedWorkspace(testCase, tempDir) {
  const seed = testCase.seed ?? {}
  for (const rel of seed.files ?? []) {
    const abs = path.join(tempDir, rel)
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, `// smoke placeholder for ${rel}\n`, "utf8")
  }
  const hasRichUnits = Array.isArray(seed.units) && seed.units.length > 0
  if (!hasRichUnits) return

  const stubTools = createRuntimeTools({ orchestrator: createStubOrchestrator() })
  const addUnits = seed.units.map((u) => ({
    id: u.id,
    title: u.title,
    kind: u.kind ?? "code",
    focus: u.focus ?? u.title,
    writeScope: u.writeScope ?? [],
    dependsOn: u.dependsOn ?? [],
  }))
  await stubTools.executeTool("tw-unit", {
    projectRoot: tempDir,
    taskId: testCase.taskId,
    taskTitle: testCase.title,
    action: "add",
    units: addUnits,
  })

  // 将评审、交卷或 retired_unsafe 状态精确补齐为合法 task.json 种子
  await mutateTask(tempDir, testCase.taskId, async (task) => {
    for (const u of seed.units) {
      const target = task.units[u.id]
      if (!target) continue
      if (u.status) target.status = u.status
      if (u.latestDeliveryId) target.latestDeliveryId = u.latestDeliveryId
      if (Array.isArray(u.authorSessionIds)) {
        target.authorSessionIds = [...u.authorSessionIds]
        for (const sid of u.authorSessionIds) {
          task.sessions[sid] = {
            sessionKey: sid,
            hostSessionId: sid.replace(/^dsh:/, ""),
            runner: "dsh-acp",
            platform: "dsh",
            mode: "managed",
            role: "owner",
            status: "completed",
          }
        }
      }
      if (u.retiredUnsafe) {
        const attId = "att-000"
        const sKey = "dsh:retired-worker-0"
        task.sessions[sKey] = {
          sessionKey: sKey,
          hostSessionId: "retired-worker-0",
          runner: "dsh-acp",
          platform: "dsh",
          mode: "managed",
          role: "owner",
          status: "failed",
        }
        task.attempts[attId] = {
          attemptId: attId,
          unitId: u.id,
          sessionKey: sKey,
          role: "owner",
          transportState: "failed",
          launchPending: false,
        }
        target.currentAttemptId = attId
        task.writeLeases[u.id] = {
          unitId: u.id,
          paths: [...(target.writeScope ?? [])],
          attemptId: attId,
          state: "retired_unsafe",
          acquiredAt: new Date().toISOString(),
          retiredAt: new Date().toISOString(),
          reason: "smoke seed retired_unsafe",
        }
      }
    }
    for (const rev of seed.reviews ?? []) {
      const sk = rev.seatSessionKey || `dsh:rev-${rev.reviewId}`
      const attId = `att-${rev.reviewId}`
      task.sessions[sk] = {
        sessionKey: sk,
        hostSessionId: sk.replace(/^dsh:/, ""),
        runner: "dsh-acp",
        platform: "dsh",
        mode: "managed",
        role: "reviewer",
        status: "completed",
      }
      task.attempts[attId] = {
        attemptId: attId,
        unitId: null,
        reviewId: rev.reviewId,
        seatId: "seat-1",
        sessionKey: sk,
        role: "reviewer",
        transportState: "settled",
        launchPending: false,
      }
      task.reviews[rev.reviewId] = {
        reviewId: rev.reviewId,
        createdRevision: task.revision,
        mode: "single",
        targets: rev.targets ?? [],
        expectedSeats: 1,
        stale: false,
        resolved: true,
        seats: [
          {
            seatId: "seat-1",
            attemptId: attId,
            sessionKey: sk,
            status: "completed",
            verdict: rev.verdict ?? "changes_requested",
            affectedUnitIds: (rev.targets ?? []).map((t) => t.unitId),
            severityCounts: { p0: 0, p1: 1, p2: 0 },
            reportId: null,
            reportPath: null,
          },
        ],
        createdAt: new Date().toISOString(),
      }
    }
    return { auditEvent: { type: "smoke-seed" }, result: task }
  })
}

async function validateToolCallsAgainstRuntime(testCase, toolCalls) {
  if (!Array.isArray(toolCalls)) {
    return { total: 0, passed: 0, direct: 0, errors: ["toolCalls 字段缺失或非数组"] }
  }
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "twr-skill-smoke-"))
  try {
    await prepareSeedWorkspace(testCase, tempDir)
    const runtimeTools = createRuntimeTools({ orchestrator: createStubOrchestrator() })
    let total = 0
    let passed = 0
    let direct = 0
    const errors = []

    for (let i = 0; i < toolCalls.length; i += 1) {
      const call = toolCalls[i]
      if (!call || typeof call.name !== "string" || !call.args || typeof call.args !== "object" || Array.isArray(call.args)) {
        total += 1
        errors.push(`#${i + 1}: 缺失合法 name 或 args 对象`)
        continue
      }
      if (call.name === "agent-dispatch" || call.name === "agent-status") {
        direct += 1
        continue
      }
      if (!["tw-board", "tw-unit", "tw-dispatch"].includes(call.name)) {
        total += 1
        errors.push(`#${i + 1} (${call.name}): 不在 Lead 工具面内`)
        continue
      }
      total += 1
      const argsWithTempRoot = replaceProjectRootPlaceholder(call.args, tempDir)
      try {
        await runtimeTools.executeTool(call.name, argsWithTempRoot, {})
        passed += 1
      } catch (err) {
        const code = err?.code ?? "ERROR"
        errors.push(`#${i + 1} ${call.name}(${argsWithTempRoot.action ?? ""}) -> ${code}: ${err?.message ?? String(err)}`)
      }
    }
    return { total, passed, direct, errors }
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function runSingleProbe(runner, modelEntry, bundle, toolCatalog, testCase, timeoutMs) {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "twr-smoke-acp-"))
  const startedAt = Date.now()
  const ac = new AbortController()
  let hostSessionId = null
  let settled = false
  try {
    const prompt = buildEvalPrompt({ bundle, toolCatalog, testCase })
    const result = await new Promise((resolve, reject) => {
      let finished = false
      const timer = setTimeout(() => {
        if (finished) return
        finished = true
        ac.abort()
        reject(new Error(`单题超时 (${timeoutMs}ms)`))
      }, timeoutMs)

      runner
        .launch({
          mode: "new",
          projectRoot: workDir,
          model: modelEntry,
          title: `skill-smoke:${bundle.label}:${testCase.id}`,
          prompt,
          signal: ac.signal,
          onBound: async (ref) => {
            hostSessionId = ref?.hostSessionId ?? null
            if (ac.signal.aborted && hostSessionId) {
              await runner.cancel({ hostSessionId, runner: runner.id, platform: runner.platform }).catch(() => {})
            }
          },
          onSettled: (payload) => {
            settled = true
            if (finished) return
            finished = true
            clearTimeout(timer)
            resolve(payload)
          },
        })
        .then((receipt) => {
          if (receipt?.session?.hostSessionId) hostSessionId = receipt.session.hostSessionId
          if (ac.signal.aborted && hostSessionId) {
            void runner.cancel({ hostSessionId, runner: runner.id, platform: runner.platform }).catch(() => {})
          }
          if (receipt?.outcome !== "accepted" && !finished) {
            finished = true
            clearTimeout(timer)
            reject(new Error(receipt?.error ?? `DSH launch outcome=${receipt?.outcome}`))
          }
        })
        .catch((err) => {
          if (finished) return
          finished = true
          clearTimeout(timer)
          reject(err)
        })
    })

    const durationMs = Date.now() - startedAt
    const parsed = extractJsonObject(result?.lastText ?? "")
    if (!parsed.ok) {
      return {
        caseId: testCase.id,
        durationMs,
        parseOk: false,
        parseError: parsed.error,
        toolCheck: { total: 0, passed: 0, direct: 0, errors: [] },
      }
    }
    const toolCheck = await validateToolCallsAgainstRuntime(testCase, parsed.data.toolCalls)
    return {
      caseId: testCase.id,
      durationMs,
      parseOk: true,
      data: parsed.data,
      toolCheck,
    }
  } catch (err) {
    ac.abort()
    return {
      caseId: testCase.id,
      durationMs: Date.now() - startedAt,
      parseOk: false,
      parseError: err?.message ?? String(err),
      toolCheck: { total: 0, passed: 0, direct: 0, errors: [] },
    }
  } finally {
    if (!settled && hostSessionId) {
      await runner.cancel({ hostSessionId, runner: runner.id, platform: runner.platform }).catch(() => {})
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

function formatProbeLine(label, res) {
  const sec = `${(res.durationMs / 1000).toFixed(1)}s`
  if (!res.parseOk) {
    return `  [${label}] ${sec} | JSON失败: ${res.parseError}`
  }
  const d = res.data
  const refs = Array.isArray(d.readReferences) && d.readReferences.length > 0 ? d.readReferences.join(",") : "(无)"
  const tc = res.toolCheck
  const toolSummary = `${tc.passed}/${tc.total}通过${tc.direct > 0 ? `+${tc.direct}直派` : ""}${tc.errors.length > 0 ? ` [${tc.errors.join(" | ")}]` : ""}`
  const dec = Array.isArray(d.decisions) ? d.decisions.slice(0, 3).join("；") : ""
  return [
    `  [${label}] ${sec} | 路由=${d.routeMode ?? "-"} | 审查=${d.reviewMode ?? "-"} | refs=${refs} | 工具校验=${toolSummary}`,
    `     判断: ${dec}`,
    `     理由: ${d.rationale ?? "-"}`,
  ].join("\n")
}

async function runDryRunSelfCheck(cases, toolCatalog, candidateBundle, baseBundle) {
  console.log("=== Skill 决策冒烟 Dry-Run 自检（零模型消耗）===")
  console.log(`候选 SKILL.md 体积: ${Buffer.byteLength(candidateBundle.content, "utf8")} B | refs: ${candidateBundle.references.join(", ")}`)
  if (baseBundle) {
    console.log(`对照基线 ${baseBundle.label} 体积: ${Buffer.byteLength(baseBundle.content, "utf8")} B | refs: ${baseBundle.references.join(", ")}`)
  }
  const sampleCalls = {
    "T1-light-routing": [
      {
        name: "tw-unit",
        args: {
          projectRoot: "__PROJECT_ROOT__",
          taskId: "fix-null-check",
          action: "add",
          unit: { id: "u1", title: "修复空 header 解析", kind: "fix", focus: "只改空值保护并补单测", writeScope: ["src/parser/header-codec.mjs", "tests/header-codec.test.mjs"] },
        },
      },
    ],
    "T2-dynamic-unit-and-params": [
      {
        name: "tw-unit",
        args: {
          projectRoot: "__PROJECT_ROOT__",
          taskId: "task-dyn",
          action: "add",
          unit: { id: "u1-fix", title: "修复首审问题", kind: "fix", focus: "修复 core.mjs 问题", writeScope: ["src/core.mjs"] },
        },
      },
      {
        name: "tw-unit",
        args: {
          projectRoot: "__PROJECT_ROOT__",
          taskId: "task-dyn",
          action: "update",
          unit: { id: "u2", dependsOn: ["u1", "u1-fix"] },
        },
      },
      {
        name: "tw-dispatch",
        args: {
          projectRoot: "__PROJECT_ROOT__",
          taskId: "task-dyn",
          action: "review",
          targetUnitIds: ["u1"],
          mode: "single",
          followup: true,
          followupReviewId: "rev-001",
        },
      },
    ],
    "T6-on-demand-references": [
      {
        name: "tw-dispatch",
        args: {
          projectRoot: "__PROJECT_ROOT__",
          taskId: "recover-lock",
          action: "unlock",
          unitId: "u1",
          verificationNote: "已确认原会话停止且工作区干净",
        },
      },
    ],
  }

  for (const tc of cases) {
    const prompt = buildEvalPrompt({ bundle: candidateBundle, toolCatalog, testCase: tc })
    const calls = sampleCalls[tc.id] ?? []
    const check = calls.length > 0 ? await validateToolCallsAgainstRuntime(tc, calls) : { total: 0, passed: 0, direct: 0, errors: [] }
    if (check.errors.length > 0) {
      throw new Error(`Dry-Run 夹具校验失败 (${tc.id}): ${check.errors.join("; ")}`)
    }
    console.log(`- ${tc.id}: Prompt ${Buffer.byteLength(prompt, "utf8")} B | 校验样本 ${check.passed}/${check.total} OK`)
  }
  console.log("Dry-Run 全部题库与 runtime/tools.mjs 桩校验通过。")
}

async function resolveTargetModel(runner, opts) {
  const roster = await runner.readStations()
  if (opts.listModels) {
    console.log("=== 本机 DSH 工位花名册与可用模型 ===")
    console.log(`Socket: ${runner.socketPath ?? "(unknown)"} | Profile: ${roster.profile}`)
    for (const [st, entries] of Object.entries(roster.stations ?? {})) {
      const text = Array.isArray(entries)
        ? entries.map((e) => `${e.provider}/${e.model}${e.effort ? `@${e.effort}` : ""}`).join(", ")
        : ""
      console.log(`  station.${st}: ${text || "(未配置)"}`)
    }
    console.log(`可用模型总数: ${(roster.models ?? []).length}`)
    for (const m of (roster.models ?? []).slice(0, 20)) {
      console.log(`  - ${m.provider}/${m.model}`)
    }
    return null
  }
  if (opts.model) {
    return parseModelSpecifier(opts.model)
  }
  if (opts.station) {
    const list = roster.stations?.[opts.station]
    if (!Array.isArray(list) || list.length === 0) {
      throw new Error(`本机 DSH 花名册未配置工位 "${opts.station}"；请改用 --model 或加 --list-models 查看可用工位`)
    }
    return list[0]
  }
  throw new Error("未指定评估模型：请显式传 --station <工位>（如 --station scout）或 --model <provider/model[@effort]>，避免误用高成本默认模型")
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  if (opts.help) {
    printUsage()
    return
  }
  const allCases = JSON.parse(await readFile(DEFAULT_CASES_PATH, "utf8"))
  const filterSet = opts.cases
    ? new Set(
        opts.cases
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null
  const cases = filterSet ? allCases.filter((c) => filterSet.has(c.id)) : allCases
  if (cases.length === 0) {
    throw new Error("未匹配到任何评测题目")
  }

  const toolCatalog = buildCompactToolCatalog()
  const candidateBundle = await loadSkillBundle(opts.skill)
  const baseBundle = opts.compare ? loadGitSkillBundle(opts.compare, opts.skill) : null

  if (opts.dryRun) {
    await runDryRunSelfCheck(cases, toolCatalog, candidateBundle, baseBundle)
    return
  }

  if (!opts.listModels && !opts.station && !opts.model) {
    throw new Error("必须显式传 --station <工位>（如 --station scout）或 --model <provider/model[@effort]>（拒绝默认猜测高成本模型）；仅查本地可用模型请传 --list-models")
  }

  const runner = new DshAcpRunner({ requireTwCli: false })
  try {
    const targetModel = await resolveTargetModel(runner, opts)
    if (!targetModel) return

    const modelLabel = `${targetModel.provider}/${targetModel.model}${targetModel.effort ? `@${targetModel.effort}` : ""}`
    const bundles = baseBundle ? [baseBundle, candidateBundle] : [candidateBundle]
    const totalJobs = bundles.length * cases.length
    console.log(`=== Skill 决策冒烟实测（通道 A: dsh-acp | 模型: ${modelLabel} | 题目: ${cases.length} × ${bundles.length} = ${totalJobs} 次）===`)

    const resultsByCase = new Map(cases.map((c) => [c.id, {}]))
    const jobs = []
    for (const tc of cases) {
      for (const b of bundles) {
        jobs.push({ tc, bundle: b })
      }
    }

    const startedAll = Date.now()
    let cursor = 0
    const worker = async (workerIdx) => {
      if (workerIdx > 0) await new Promise((r) => setTimeout(r, workerIdx * DEFAULT_STAGGER_MS))
      while (cursor < jobs.length) {
        const idx = cursor
        cursor += 1
        const { tc, bundle } = jobs[idx]
        const res = await runSingleProbe(runner, targetModel, bundle, toolCatalog, tc, opts.timeoutMs)
        resultsByCase.get(tc.id)[bundle.label] = res
      }
    }
    await Promise.all(Array.from({ length: Math.min(opts.concurrency, jobs.length) }, (_, idx) => worker(idx)))
    const wallMs = Date.now() - startedAll

    console.log("")
    for (const tc of cases) {
      console.log(`【${tc.id}】${tc.title}`)
      console.log(`  核对要点: ${tc.checkpoints.join(" ｜ ")}`)
      const row = resultsByCase.get(tc.id)
      for (const b of bundles) {
        console.log(formatProbeLine(b.label, row[b.label]))
      }
      console.log("")
    }

    for (const b of bundles) {
      let jsonOk = 0
      let toolPassed = 0
      let toolTotal = 0
      for (const tc of cases) {
        const r = resultsByCase.get(tc.id)[b.label]
        if (r.parseOk) jsonOk += 1
        toolPassed += r.toolCheck.passed
        toolTotal += r.toolCheck.total
      }
      console.log(`汇总 [${b.label}]: JSON合法 ${jsonOk}/${cases.length} | runtime/tools 校验一次通过 ${toolPassed}/${toolTotal} | 总耗时 ${(wallMs / 1000).toFixed(1)}s`)
    }
  } finally {
    await runner.drain().catch(() => {})
    runner.close()
  }
}

main().catch((err) => {
  console.error(`[skill-smoke] 失败：${err?.message ?? String(err)}`)
  process.exitCode = 1
})
