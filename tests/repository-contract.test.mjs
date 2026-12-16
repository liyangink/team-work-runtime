import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { access, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { installAgyPlugin } from "../hosts/agy/install.mjs"
import { MCP_TOOL_NAMES } from "../hosts/mcp/server.mjs"
import { FORBIDDEN_PACK_PREFIX_RE } from "../scripts/test-pack.mjs"
import { validateLayout } from "../scripts/test-plan.mjs"

const projectRoot = path.resolve(fileURLToPath(new URL("../", import.meta.url)))

test("v3 纯历史业务目录已清理且测试分层布局完整", async () => {
  for (const removed of [
    "runtime-v3",
    "workflow",
    "team-work",
    "evals/runner.mjs",
    "evals/tool-help-blind/run.mjs",
    "policy",
    "skills/team-work-v3",
    "bin/tw.mjs",
    "dsh",
    "mcp",
    "agy",
  ]) {
    await assert.rejects(
      access(path.join(projectRoot, removed)),
      (err) => err?.code === "ENOENT",
      `v3 遗留路径必须已清除：${removed}`,
    )
  }
  await assert.doesNotReject(access(path.join(projectRoot, "docs/twr-v4-architecture-design.md")))
  validateLayout(projectRoot)
})

test("core/ 层严格保持零业务与外部模块耦合", async () => {
  const coreDir = path.join(projectRoot, "core")
  const files = (await readdir(coreDir)).filter((f) => f.endsWith(".mjs"))
  assert.deepEqual(files.sort(), ["digest.mjs", "fs-atomic.mjs", "path-guard.mjs", "rules-loader.mjs"])

  const importPattern = /(?:import|from)\s+["']([^"']+)["']/g
  for (const file of files) {
    const content = await readFile(path.join(coreDir, file), "utf8")
    for (const match of content.matchAll(importPattern)) {
      const spec = match[1]
      const allowed = spec.startsWith("node:") || spec.startsWith("./")
      assert.equal(allowed, true, `core/${file} 禁止引入外部或业务依赖：${spec}`)
    }
  }
})

test("runtime/ 严格保持 100% 平台无关，仅依赖 core/ 与 node 内置", async () => {
  const runtimeDir = path.join(projectRoot, "runtime")
  const files = (await readdir(runtimeDir)).filter((f) => f.endsWith(".mjs"))
  assert.deepEqual(files.sort(), ["board.mjs", "dag.mjs", "leases.mjs", "store.mjs", "tools.mjs"])

  const importPattern = /(?:import|from)\s+["']([^"']+)["']/g
  for (const file of files) {
    const content = await readFile(path.join(runtimeDir, file), "utf8")
    for (const match of content.matchAll(importPattern)) {
      const spec = match[1]
      const allowed = spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../core/")
      assert.equal(allowed, true, `runtime/${file} 禁止引入平台或宿主依赖：${spec}`)
    }
  }
})

test("transport/ 严格保持零宿主与零 runtime 静态耦合，仅依赖 core/ 与 node 内置", async () => {
  const transportDir = path.join(projectRoot, "transport")
  const runnersDir = path.join(transportDir, "runners")
  const topFiles = (await readdir(transportDir)).filter((f) => f.endsWith(".mjs")).sort()
  const subFiles = (await readdir(runnersDir)).filter((f) => f.endsWith(".mjs")).sort()
  assert.deepEqual(topFiles, ["orchestrator.mjs", "runner.mjs"])
  assert.deepEqual(subFiles, ["acp-client.mjs", "agy-conv.mjs", "dsh-acp.mjs", "dsh-local.mjs", "sidecar-client.mjs"])

  const importPattern = /(?:import|from)\s+["']([^"']+)["']/g
  for (const rel of [
    ...topFiles.map((f) => path.join("transport", f)),
    ...subFiles.map((f) => path.join("transport/runners", f)),
  ]) {
    const content = await readFile(path.join(projectRoot, rel), "utf8")
    for (const match of content.matchAll(importPattern)) {
      const spec = match[1]
      const allowed =
        spec.startsWith("node:") ||
        spec.startsWith("./") ||
        spec.startsWith("../runner.mjs") ||
        spec.startsWith("../core/") ||
        spec.startsWith("../../core/")
      assert.equal(allowed, true, `${rel} 禁止引入宿主、runtime 或第三方依赖：${spec}`)
    }
  }
})

test("出厂规则完整，DSH 与通用 MCP 宿主边界隔离、工具预算固定且入口极薄", async () => {
  for (const relRule of [
    "rules/common/index.md",
    "rules/roles/scout.md",
    "rules/roles/architect.md",
    "rules/roles/builder.md",
    "rules/roles/reviewer.md",
    "rules/roles/expert.md",
  ]) {
    await assert.doesNotReject(access(path.join(projectRoot, relRule)), `缺少出厂规则文件：${relRule}`)
  }

  const collectCodeFiles = async (dir, extension) => {
    const entries = await readdir(dir, { withFileTypes: true })
    const out = []
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) out.push(...(await collectCodeFiles(full, extension)))
      else if (extension.test(ent.name)) out.push(full)
    }
    return out
  }
  const referencePattern = /(?:(?:import|from)\s+|import\s*\(\s*|new\s+URL\s*\(\s*)["']([^"']+)["']/g
  for (const [host, extension, forbidden] of [
    ["dsh", /\.m?js$/, /(?:^|\/)hosts\/agy(?:\/|$)|\.\.\/agy\/|mcp|sidecar|@modelcontextprotocol/],
    ["mcp", /\.mjs$/, /(?:^|\/)hosts\/(?:agy|dsh)(?:\/|$)|\.\.\/(?:agy|dsh)\//],
  ]) {
    for (const file of await collectCodeFiles(path.join(projectRoot, "hosts", host), extension)) {
      const content = await readFile(file, "utf8")
      for (const [, spec] of content.matchAll(referencePattern)) {
        const resolved = spec.startsWith(".") ? path.relative(projectRoot, path.resolve(path.dirname(file), spec)) : spec
        assert.ok(!forbidden.test(spec) && !forbidden.test(resolved), `${path.relative(projectRoot, file)} 不得耦合宿主实现：${spec}`)
      }
    }
  }

  assert.equal(MCP_TOOL_NAMES.length <= 10, true)
  assert.equal(MCP_TOOL_NAMES.length, 8)

  const twMcpBin = await readFile(path.join(projectRoot, "bin/tw-mcp.mjs"), "utf8")
  assert.match(twMcpBin, /from\s+["']\.\.\/hosts\/mcp\/server\.mjs["']/)
  assert.doesNotMatch(twMcpBin, /\.\.\/mcp\//)
})

test("package.json 与 docs/file-inventory.json 严格遵守 v4 发布白名单与库存闭环", async () => {
  const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"))
  const inv = JSON.parse(await readFile(path.join(projectRoot, "docs/file-inventory.json"), "utf8"))

  assert.equal(pkg.version, "1.2.0", "当前发行版本号须保持 1.2.0")
  assert.equal(pkg.main, "./hosts/dsh/index.mjs")
  assert.equal(pkg.bin?.tw, undefined, "v4 package.json 不得继续声明旧 tw 命令")
  assert.deepEqual(pkg.bin, { "tw-mcp": "bin/tw-mcp.mjs" })
  assert.deepEqual(pkg.exports, {
    ".": "./hosts/dsh/index.mjs",
    "./client": "./hosts/dsh/client/badge.js",
    "./mcp": "./hosts/mcp/server.mjs",
    "./package.json": "./package.json",
  })
  assert.deepEqual([...(pkg.files ?? [])].sort(), [
    "LICENSE",
    "README.md",
    "bin/",
    "cordis.patch.yml",
    "core/",
    "hosts/",
    "rules/",
    "runtime/",
    "skills/team-work/",
    "transport/",
  ])

  assert.equal(inv.schemaVersion, "4.0")
  assert.deepEqual(inv.sharedBuild, ["package.json"])
  const sharedSkill = "skills/team-work/SKILL.md"
  const obsoleteSkillDir = "hosts/agy/skills/team-work"
  assert.equal((await lstat(path.join(projectRoot, sharedSkill))).isFile(), true)
  assert.ok(inv.newImplementation.includes(sharedSkill))
  assert.ok(!inv.newImplementation.includes(`${obsoleteSkillDir}/SKILL.md`))
  await assert.rejects(lstat(path.join(projectRoot, obsoleteSkillDir)), { code: "ENOENT" })
  assert.equal(FORBIDDEN_PACK_PREFIX_RE.test(sharedSkill), false)
  for (const unshipped of ["skills/clarity/SKILL.md", "skills/team-work-v3/SKILL.md"]) {
    assert.equal(FORBIDDEN_PACK_PREFIX_RE.test(unshipped), true, `不得发布 ${unshipped}`)
  }
  const all = [...(inv.newImplementation ?? []), ...(inv.sharedBuild ?? [])]
  assert.equal(new Set(all).size, all.length, "docs/file-inventory.json 不得包含重复条目")
  for (const protectedUntracked of [
    "docs/mcp-error-hints-research.md",
    "docs/twr-agy-config-and-dispatch-design-review.md",
    "workspace.json",
  ]) {
    assert.equal(all.includes(protectedUntracked), false, `未跟踪参考文档不得写进正式库存清单：${protectedUntracked}`)
  }
  for (const rel of all) {
    assert.equal(/^(?:dsh|mcp|agy|runtime-v3|workflow|team-work|policy|skills\/team-work-v3)\//.test(rel), false, `v4 库存不得保留已删目录：${rel}`)
    await assert.doesNotReject(access(path.join(projectRoot, rel)), `库存条目在磁盘缺失：${rel}`)
  }

  // 双向校验受控实现目录文件与库存条目精确同步，避免新增代码或测试漏登
  const controlledRoots = ["bin", "core", "runtime", "transport", "hosts", "rules", "scripts", "skills/team-work", "tests"]
  const walkControlled = async (dirRel) => {
    const entries = await readdir(path.join(projectRoot, dirRel), { withFileTypes: true })
    const out = []
    for (const ent of entries) {
      if (ent.name === ".DS_Store") continue
      const nextRel = path.posix.join(dirRel, ent.name)
      if (ent.isDirectory()) out.push(...(await walkControlled(nextRel)))
      else out.push(nextRel)
    }
    return out
  }
  const diskFiles = (await Promise.all(controlledRoots.map(walkControlled))).flat().sort()
  const listedFiles = (inv.newImplementation ?? [])
    .filter((rel) => controlledRoots.some((dir) => rel.startsWith(`${dir}/`)))
    .sort()
  assert.deepEqual(diskFiles, listedFiles, "受控实现目录磁盘文件与 docs/file-inventory.json 必须精确双向对齐")
})

test("AGY 安装仅升级六处受管软链与自包含 mcp_config.json，保留自建内容并拒绝非受管冲突", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "twr-agy-install-"))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const home = path.join(tmp, "home")
  const target = path.join(home, ".gemini/config/plugins/team-work-runtime")
  const agy = path.join(projectRoot, "hosts/agy")
  const missing = path.join(tmp, "missing")
  const expected = {
    "plugin.json": "hosts/agy/plugin.json",
    "hooks.json": "hosts/agy/hooks.json",
    hooks: "hosts/agy/hooks",
    sidecars: "hosts/agy/sidecars",
    "skills/team-work": "skills/team-work",
    "skills/agent-dispatch": "hosts/agy/skills/agent-dispatch",
  }
  const expectedBin = await realpath(path.join(projectRoot, "bin/tw-mcp.mjs"))
  async function assertMounted(dir, nodePath = process.execPath) {
    for (const container of [dir, path.join(dir, "skills")]) assert.ok((await lstat(container)).isDirectory())
    for (const [slot, source] of Object.entries(expected)) {
      assert.equal(await readlink(path.join(dir, slot)), await realpath(path.join(projectRoot, source)))
    }
    const mcpPath = path.join(dir, "mcp_config.json")
    assert.ok((await lstat(mcpPath)).isFile())
    assert.deepEqual(JSON.parse(await readFile(mcpPath, "utf8")), {
      mcpServers: {
        "team-work-runtime": {
          command: nodePath,
          args: [expectedBin, "--host", "agy"],
        },
      },
    })
  }

  await mkdir(path.dirname(target), { recursive: true })
  await symlink(agy, target)
  const mounted = installAgyPlugin({ env: { HOME: home } })
  assert.equal(mounted.mounts.length, 6)
  assert.equal(mounted.mcpConfig.command, process.execPath)
  await assertMounted(target)
  const danglingTarget = path.join(tmp, "old-broken")
  await symlink(missing, danglingTarget)
  installAgyPlugin({ targetDir: danglingTarget })
  await assertMounted(danglingTarget)

  const skills = path.join(target, "skills")
  await rename(skills, path.join(tmp, "old-skills"))
  await symlink(missing, skills)
  const managed = path.join(target, "hooks")
  await rm(managed)
  await symlink(missing, managed)
  const mcpConfig = path.join(target, "mcp_config.json")
  await rm(mcpConfig)
  await symlink(missing, mcpConfig)
  const unknown = path.join(target, "unmanaged-dangling")
  await symlink(missing, unknown)
  const userFile = path.join(target, "notes.txt")
  await writeFile(userFile, "保留用户内容")
  installAgyPlugin({ targetDir: target })
  const unknownSkill = path.join(skills, "unmanaged-dangling")
  await symlink(missing, unknownSkill)
  installAgyPlugin({ targetDir: target, nodePath: "/custom/node" })
  await assertMounted(target, "/custom/node")
  assert.equal(await readlink(unknown), missing)
  assert.equal(await readlink(unknownSkill), missing)
  assert.equal(await readFile(userFile, "utf8"), "保留用户内容")

  for (const [name, slot, content, error] of [
    ["target-file", "", "不可覆盖", /拒绝覆盖非软链容器/],
    ["skills-file", "skills", "不可覆盖", /拒绝覆盖非软链容器/],
    ["managed-file", "plugin.json", "不可覆盖", /拒绝覆盖非软链受管位/],
    ["managed-dir", "skills/team-work", null, /拒绝覆盖非软链受管位/],
    ["mcp-text", "mcp_config.json", "不可覆盖", /拒绝覆盖非软链受管位/],
    [
      "mcp-extra-server",
      "mcp_config.json",
      JSON.stringify({ mcpServers: { "team-work-runtime": { command: "tw-mcp" }, other: { command: "x" } } }),
      /拒绝覆盖非软链受管位/,
    ],
    ["mcp-dir", "mcp_config.json", null, /拒绝覆盖非软链受管位/],
  ]) {
    const dir = path.join(tmp, name)
    const conflict = path.join(dir, slot)
    if (content === null) await mkdir(conflict, { recursive: true })
    else {
      await mkdir(path.dirname(conflict), { recursive: true })
      await writeFile(conflict, content)
    }
    assert.throws(() => installAgyPlugin({ targetDir: dir }), error)
    if (content === null) assert.ok((await lstat(conflict)).isDirectory())
    else assert.equal(await readFile(conflict, "utf8"), content)
  }
})

test("test-layers.mjs --isolated 在未隔离环境下对 e2e 与 release 严格拒跑", () => {
  const layersScript = path.join(projectRoot, "scripts/test-layers.mjs")
  const unisolatedEnv = {
    PATH: process.env.PATH ?? "",
    HOME: os.userInfo().homedir,
  }
  for (const mode of ["e2e", "release"]) {
    const res = spawnSync(process.execPath, [layersScript, mode, "--isolated"], {
      cwd: projectRoot,
      env: unisolatedEnv,
      encoding: "utf8",
      timeout: 15_000,
    })
    assert.notEqual(res.status, 0, `${mode} --isolated 在未隔离环境必须拒绝运行`)
    assert.match(`${res.stderr ?? ""}${res.stdout ?? ""}`, /隔离|sandbox-exec|TWR_TEST_ISOLATION/)
  }
})
