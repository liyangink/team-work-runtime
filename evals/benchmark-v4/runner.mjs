// runner.mjs — TWR v4 基准评测环境装配器、多 Provider 工位配置生成器、防作弊工作树与无头进程驱动器
// 严格遵守仓库脱敏规则：不内置任何私有 provider 名称、账号或本地路径；缺失外部配置时显式标记 unresolved 并返回修复指引。
import { execFileSync, spawn } from "node:child_process"
import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../..")

export const STATION_KEYS = Object.freeze(["scout", "architect", "builder", "reviewer", "expert", "default"])

const DEFAULT_V4_ROLE_SPECS = Object.freeze({
  lead: { model: "glm-5.3", effort: "high", defaultProvider: null },
  stations: {
    scout: { model: "deepseek-flash", effort: "high", defaultProvider: "deepseek-official" },
    architect: { model: "deepseek-flash", effort: "high", defaultProvider: "deepseek-official" },
    builder: { model: "deepseek-flash", effort: "high", defaultProvider: "deepseek-official" },
    default: { model: "deepseek-flash", effort: "high", defaultProvider: "deepseek-official" },
    reviewer: { model: "glm-5.3", effort: "high", defaultProvider: null },
    expert: { model: "gpt-6.2-sol", effort: "xhigh", defaultProvider: null },
  },
})

// 安全边界守卫：任何物理清理目录必须位于系统临时目录（/tmp、/private/tmp 或 os.tmpdir()）下至少一级子目录，严禁触碰仓库或用户主目录
export function assertSafeScratchDir(targetPath, label = "scratchDir") {
  if (!targetPath || typeof targetPath !== "string") {
    throw new Error(`${label} 必须是非空路径字符串`)
  }
  const resolved = path.resolve(targetPath)
  const tmpRoots = [...new Set([os.tmpdir(), "/tmp", "/private/tmp"].map((p) => path.resolve(p)))]
  const underTmp = tmpRoots.some(
    (root) => resolved.startsWith(root + path.sep) && resolved.slice(root.length + 1).length >= 4,
  )
  if (
    !underTmp ||
    resolved === REPO_ROOT ||
    resolved.startsWith(REPO_ROOT + path.sep) ||
    resolved === path.resolve(os.homedir())
  ) {
    const err = new Error(`安全拒绝：${label} (${resolved}) 不在受控临时目录内，拒绝执行破坏性清理`)
    err.code = "UNSAFE_SCRATCH_PATH"
    throw err
  }
  return resolved
}

export async function loadTasksRegistry(registryPath = path.join(HERE, "tasks.json")) {
  return JSON.parse(await readFile(registryPath, "utf8"))
}

function normalizeRoleEntry(raw, fallbackSpec, roleLabel, unresolved) {
  const provider =
    typeof raw?.provider === "string" && raw.provider.trim()
      ? raw.provider.trim()
      : (fallbackSpec.defaultProvider ?? null)
  const model =
    typeof raw?.model === "string" && raw.model.trim()
      ? raw.model.trim()
      : fallbackSpec.model
  const effort =
    typeof raw?.effort === "string" && raw.effort.trim()
      ? raw.effort.trim()
      : fallbackSpec.effort

  if (!provider || provider === "unresolved" || provider.toLowerCase() === "agy") {
    unresolved.push({
      field: `modelsConfig.${roleLabel}.provider`,
      model,
      fix: `请在 --models-config JSON 文件中显式配置 ${roleLabel}.provider（对应 ${model} 在当前 DSH 宿主的可用 provider 名称）`,
    })
  }
  return {
    provider: provider || "unresolved",
    model,
    effort,
  }
}

/**
 * 解析并校验 v4 评测外部环境与多 Provider 角色模型路由。
 * 绝不猜测私有 provider；除官方公开默认 deepseek-official 外，缺失的 provider 一律标记 unresolved。
 */
export function resolveV4EvalEnvironment(env = process.env, overrides = {}) {
  const dshBin = overrides.dshBin ?? env.EVAL_DSH_BIN ?? null
  const modelsConfig = overrides.modelsConfig ?? null
  const unresolved = []

  if (!dshBin || typeof dshBin !== "string" || !dshBin.trim()) {
    unresolved.push({
      field: "dshBin",
      fix: "通过 --dsh-bin <path> 或环境变量 EVAL_DSH_BIN 指定 >=0.3.0-rc.3 的 dsh CLI 可执行文件路径",
    })
  }

  const rawStations = modelsConfig?.stations ?? {}
  const lead = normalizeRoleEntry(modelsConfig?.lead, DEFAULT_V4_ROLE_SPECS.lead, "lead", unresolved)
  const stations = {}
  for (const key of STATION_KEYS) {
    stations[key] = normalizeRoleEntry(
      rawStations[key],
      DEFAULT_V4_ROLE_SPECS.stations[key],
      `stations.${key}`,
      unresolved,
    )
  }

  return {
    ok: unresolved.length === 0,
    status: unresolved.length === 0 ? "resolved" : "unresolved",
    dshBin: dshBin?.trim() || "unresolved",
    resolvedModels: { lead, stations },
    unresolved,
  }
}

/**
 * 生成 DSH 0.3.0-rc.4 隔离评测的基础 profile cordis.patch.yml 列表。
 */
export function buildBaseProfilePatch({ llmPiAiPatch = null } = {}) {
  if (llmPiAiPatch !== null && llmPiAiPatch !== undefined && llmPiAiPatch.id !== "llm-pi-ai") {
    throw new Error("buildBaseProfilePatch 若提供 llmPiAiPatch，则其 id 必须为 'llm-pi-ai'")
  }
  return [
    { id: "credentials", disabled: false },
    ...(llmPiAiPatch ? [llmPiAiPatch] : []),
    { id: "session-title-llm", disabled: true },
    { id: "session-telemetry-otel", disabled: true },
    { id: "tool-web", disabled: true },
    // 禁用 goal 机制与 DSH 原生 agent-team / 外部文件系统 skill 发现，防止混入宿主外部全局 skill 或绕过轮次限制
    { id: "tool-goal", disabled: true },
    { id: "goal-round-driver", disabled: true },
    { id: "command-goal", disabled: true },
    { id: "agent-team", disabled: true },
    { id: "tool-agent-team", disabled: true },
    { id: "skill-filesystem", disabled: true },
    { id: "upstream-skills", disabled: true },
    // workspace-write 以会话 cwd（评测工作区）为写入边界，阻止子会话越界修改工作区外文件
    { id: "sandbox-policy", config: { mode: "workspace-write" } },
    { id: "approval", config: { policy: "never" } },
    {
      id: "permission",
      config: {
        defaultPreset: "workspace-write",
        presets: {
          "read-only": { sandbox: "read-only", approval: "never" },
          "workspace-write": { sandbox: "workspace-write", approval: "never" },
          "danger-full-access": { sandbox: "danger-full-access", approval: "never" },
        },
      },
    },
  ]
}

function toStationCandidate(entry, label) {
  if (!entry || typeof entry !== "object") {
    throw new Error(`${label} 模型配置缺失`)
  }
  const provider = typeof entry.provider === "string" ? entry.provider.trim() : ""
  const model = typeof entry.model === "string" ? entry.model.trim() : ""
  const effort = typeof entry.effort === "string" ? entry.effort.trim() : ""
  if (!provider || provider === "unresolved" || !model) {
    const err = new Error(`${label} provider/model unresolved：请提供有效配置后再生成覆盖 patch`)
    err.code = "EVAL_MODEL_UNRESOLVED"
    throw err
  }
  if (provider.toLowerCase() === "agy") {
    throw new Error(`${label} 禁止在 DSH 宿主配置保留名称 "agy"`)
  }
  return {
    provider,
    model,
    ...(effort ? { effort } : {}),
  }
}

/**
 * 生成 v4 实验组（V4-C1）的 --patch 叠加层，严格对齐 hosts/dsh/settings.mjs 的 6 工位 stations 契约。
 */
export function buildV4OverlayPatch({ resolvedModels, staticReviewOnly = false } = {}) {
  const lead = toStationCandidate(resolvedModels?.lead, "lead")
  const stations = {}
  for (const key of STATION_KEYS) {
    stations[key] = [toStationCandidate(resolvedModels?.stations?.[key], `stations.${key}`)]
  }

  return [
    {
      id: "agent-default-model",
      config: {
        provider: lead.provider,
        model: lead.model,
        ...(lead.effort ? { reasoningEffort: lead.effort } : {}),
      },
    },
    { id: "subagent", config: { maxDepth: 2 } },
    { id: "tool-subagent-fork", disabled: true },
    { id: "tool-workflow", disabled: true },
    { id: "workflow-ptc", disabled: true },
    ...(staticReviewOnly ? [{ id: "tool-bash", disabled: true }, { id: "tool-jobs", disabled: true }] : []),
    {
      id: "team-work-dsh",
      config: {
        stations,
      },
    },
  ]
}

export async function materializeGovernanceWorkspace({ fixtureDir, targetDir }) {
  const safeTarget = assertSafeScratchDir(targetDir, "targetDir")
  await rm(safeTarget, { recursive: true, force: true })
  await mkdir(safeTarget, { recursive: true })
  await cp(fixtureDir, safeTarget, {
    recursive: true,
    filter: (src) =>
      path.basename(src) !== "task-spec.json" &&
      path.basename(src) !== ".git" &&
      path.basename(src) !== ".team-work",
  })
  execFileSync("git", ["init", "-q"], { cwd: safeTarget })
  execFileSync("git", ["config", "user.email", "eval@example.com"], { cwd: safeTarget })
  execFileSync("git", ["config", "user.name", "eval"], { cwd: safeTarget })
  execFileSync("git", ["add", "-A"], { cwd: safeTarget })
  execFileSync("git", ["commit", "-q", "-m", "baseline"], { cwd: safeTarget })
  return { targetDir: safeTarget }
}

const PACKAGE_SHIPPED_ENTRIES = Object.freeze([
  "bin",
  "cordis.patch.yml",
  "core",
  "hosts",
  "rules",
  "runtime",
  "transport",
  "skills/team-work",
  "package.json",
])

/**
 * 构建物理隔离的 DSH Home，并将 v4 发布白名单文件与运行依赖装配到 eval-headless profile。
 */
export async function setupIsolatedDshHome({
  dshHomeDir,
  credentialsSourcePath = null,
  llmPiAiPatch = null,
  extraBundles = [],
  repoRoot = REPO_ROOT,
}) {
  const safeHome = assertSafeScratchDir(dshHomeDir, "dshHomeDir")
  if (credentialsSourcePath && path.resolve(credentialsSourcePath).startsWith(safeHome + path.sep)) {
    throw new Error("credentialsSourcePath 不得位于待清理的临时 dshHomeDir 内")
  }
  const profileDir = path.join(safeHome, "profiles", "eval-headless")
  const profileNodeModules = path.join(profileDir, "node_modules")
  const twrCopyDir = path.join(profileNodeModules, "team-work-runtime")
  await rm(safeHome, { recursive: true, force: true })
  await mkdir(twrCopyDir, { recursive: true })

  if (credentialsSourcePath) {
    const credBuf = await readFile(credentialsSourcePath)
    const credTarget = path.join(safeHome, ".credentials.yaml")
    await writeFile(credTarget, credBuf, { mode: 0o600 })
    await chmod(credTarget, 0o600)
  }

  for (const entry of PACKAGE_SHIPPED_ENTRIES) {
    const src = path.join(repoRoot, entry)
    const dst = path.join(twrCopyDir, entry)
    await mkdir(path.dirname(dst), { recursive: true })
    await cp(src, dst, { recursive: true, dereference: true })
  }

  // 复制 v4 唯一运行时第三方依赖 @deepseek-ai/schemastery（确保脱离仓库也可被独立 ESM 解析）
  const schemasterySrc = path.join(repoRoot, "node_modules", "@deepseek-ai", "schemastery")
  const hasSchemastery = await stat(schemasterySrc).then((s) => s.isDirectory()).catch(() => false)
  if (hasSchemastery) {
    const schemasteryDst = path.join(twrCopyDir, "node_modules", "@deepseek-ai", "schemastery")
    await mkdir(path.dirname(schemasteryDst), { recursive: true })
    await cp(schemasterySrc, schemasteryDst, { recursive: true, dereference: true })
  }

  const profileDependencies = { "team-work-runtime": `file:${twrCopyDir}` }
  const profileBundles = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-headless", "team-work-runtime"]
  const mountedBundles = []

  for (const rawBundleDir of extraBundles ?? []) {
    if (typeof rawBundleDir !== "string" || !rawBundleDir.trim()) continue
    const absBundleDir = path.resolve(rawBundleDir.trim())
    const bundlePkg = JSON.parse(await readFile(path.join(absBundleDir, "package.json"), "utf8"))
    const pkgName = typeof bundlePkg?.name === "string" ? bundlePkg.name.trim() : ""
    if (!pkgName) {
      throw new Error(`extraBundle 缺少有效 package.json name：${absBundleDir}`)
    }
    const linkTarget = path.join(profileNodeModules, ...pkgName.split("/"))
    await mkdir(path.dirname(linkTarget), { recursive: true })
    await symlink(absBundleDir, linkTarget, "dir")
    profileDependencies[pkgName] = `file:${absBundleDir}`
    if (!profileBundles.includes(pkgName)) {
      profileBundles.push(pkgName)
    }
    mountedBundles.push({ name: pkgName, dir: absBundleDir })
  }

  const profilePkg = {
    name: "dsh-profile-eval-headless",
    private: true,
    dependencies: profileDependencies,
    dsh: {
      profile: {
        bundles: profileBundles,
      },
    },
  }
  await writeFile(path.join(profileDir, "package.json"), JSON.stringify(profilePkg, null, 2) + "\n", "utf8")
  const basePatch = buildBaseProfilePatch({ llmPiAiPatch })
  await writeFile(path.join(profileDir, "cordis.patch.yml"), JSON.stringify(basePatch, null, 2) + "\n", "utf8")
  return { dshHomeDir: safeHome, profileDir, twrCopyDir, mountedBundles }
}

// 离线评测网络拦截桩：在临时目录生成与命令同名的可执行脚本，注入子进程 PATH 最前端
export const OFFLINE_BLOCKED_COMMANDS = [
  "curl",
  "wget",
  "nc",
  "ncat",
  "telnet",
  "pip",
  "pip3",
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "uv",
]

const OFFLINE_GUARD_SOURCE = [
  "#!/bin/sh",
  'echo "离线评测环境：网络访问命令已被禁用（${0}）。请仅使用工作区内已有资料。" >&2',
  "exit 1",
  "",
].join("\n")

const PYTHON_NETWORK_GUARD_SOURCE = [
  "import socket",
  "def _blocked(*args, **kwargs):",
  '    raise OSError("离线评测环境：Python socket 网络连接已禁用。")',
  "socket.socket.connect = _blocked",
  "socket.socket.connect_ex = _blocked",
  "socket.create_connection = _blocked",
  "socket.getaddrinfo = _blocked",
  "",
].join("\n")

const GIT_REMOTE_GUARD_SOURCE = [
  "#!/bin/sh",
  'REAL_GIT="__REAL_GIT__"',
  'for arg in "$@"; do',
  '  case "$arg" in',
  "    clone|fetch|pull|push|remote|ls-remote|submodule)",
  '      echo "离线评测环境：禁止 git 远程命令 ($arg)。请仅检查当前本地提交。" >&2',
  "      exit 1",
  "      ;;",
  "  esac",
  "done",
  'exec "$REAL_GIT" "$@"',
  "",
].join("\n")

function findRealGitPath() {
  try {
    return execFileSync("which", ["git"], { encoding: "utf8" }).trim() || "/usr/bin/git"
  } catch {
    return "/usr/bin/git"
  }
}

export const OFFLINE_PACKAGE_MANAGER_ENV = Object.freeze({
  PIP_NO_INDEX: "1",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  NPM_CONFIG_OFFLINE: "true",
  UV_OFFLINE: "1",
  HF_HUB_OFFLINE: "1",
  TRANSFORMERS_OFFLINE: "1",
})

export async function createOfflineGuardBin() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "twr-offline-bin-"))
  for (const cmd of OFFLINE_BLOCKED_COMMANDS) {
    const binPath = path.join(dir, cmd)
    await writeFile(binPath, OFFLINE_GUARD_SOURCE, { mode: 0o755 })
    await chmod(binPath, 0o755)
  }
  const realGit = findRealGitPath()
  const gitGuardPath = path.join(dir, "git")
  await writeFile(gitGuardPath, GIT_REMOTE_GUARD_SOURCE.replace("__REAL_GIT__", realGit), { mode: 0o755 })
  await chmod(gitGuardPath, 0o755)
  await writeFile(path.join(dir, "sitecustomize.py"), PYTHON_NETWORK_GUARD_SOURCE, { mode: 0o644 })
  return dir
}

export async function runHeadlessTurn({
  dshBin,
  dshHomeDir,
  workspaceDir,
  patchPath,
  sessionId = null,
  prompt,
  timeoutMs = 900_000,
}) {
  const offlineGuardDir = await createOfflineGuardBin()
  const cleanupOfflineGuard = () => {
    rm(offlineGuardDir, { recursive: true, force: true }).catch(() => {})
  }
  return new Promise((resolve, reject) => {
    const args = [
      "--profile",
      "eval-headless",
      "--patch",
      patchPath,
      "--permission-mode",
      "workspace-write",
      "--approval-policy",
      "never",
    ]
    if (sessionId) args.push("--session-id", sessionId)
    args.push("--json", prompt)
    const child = spawn(dshBin, args, {
      cwd: workspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        ...OFFLINE_PACKAGE_MANAGER_ENV,
        DSH_HOME: dshHomeDir,
        PATH: `${offlineGuardDir}${path.delimiter}${process.env.PATH ?? ""}`,
        PYTHONPATH: process.env.PYTHONPATH
          ? `${offlineGuardDir}${path.delimiter}${process.env.PYTHONPATH}`
          : offlineGuardDir,
      },
    })
    let stdout = ""
    let stderr = ""
    let lineBuffer = ""
    const events = []
    let capturedSessionId = sessionId
    let timedOut = false
    let settled = false
    let finalGraceTimer = null
    let forceKillTimer = null
    const recordLine = (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let ev
      try {
        ev = JSON.parse(trimmed)
      } catch {
        return
      }
      events.push(ev)
      if (ev.type === "session" && typeof ev.sessionId === "string" && ev.sessionId) {
        capturedSessionId = ev.sessionId
      }
    }
    const finish = (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (finalGraceTimer) clearTimeout(finalGraceTimer)
      if (forceKillTimer) clearTimeout(forceKillTimer)
      if (lineBuffer.trim()) recordLine(lineBuffer)
      const finalEv = events.findLast((e) => e.type === "final")
      cleanupOfflineGuard()
      resolve({
        exitCode: exitCode ?? null,
        sessionId: capturedSessionId,
        finalText: finalEv?.text ?? "",
        events,
        stderr,
        timedOut,
      })
    }
    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      try {
        child.kill("SIGTERM")
      } catch {}
      forceKillTimer = setTimeout(() => {
        if (settled) return
        try {
          child.kill("SIGKILL")
        } catch {}
        finish(null)
      }, 2000)
    }, timeoutMs)
    child.stdout.on("data", (chunk) => {
      stdout += chunk
      lineBuffer += chunk
      let newlineIndex
      while ((newlineIndex = lineBuffer.indexOf("\n")) !== -1) {
        recordLine(lineBuffer.slice(0, newlineIndex))
        lineBuffer = lineBuffer.slice(newlineIndex + 1)
      }
      if (!finalGraceTimer && (events.some((e) => e.type === "final") || stdout.includes('{"type":"final"'))) {
        finalGraceTimer = setTimeout(() => {
          try {
            child.kill("SIGTERM")
          } catch {}
          setTimeout(() => {
            try {
              child.kill("SIGKILL")
            } catch {}
            finish(0)
          }, 1000)
        }, 3000)
      }
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    child.on("error", (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (finalGraceTimer) clearTimeout(finalGraceTimer)
      if (forceKillTimer) clearTimeout(forceKillTimer)
      cleanupOfflineGuard()
      reject(err)
    })
    child.on("close", (exitCode) => finish(exitCode))
  })
}
