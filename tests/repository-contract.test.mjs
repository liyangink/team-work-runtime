import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { access, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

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
  assert.deepEqual(files.sort(), ["board.mjs", "dag.mjs", "leases.mjs", "review-policy.mjs", "store.mjs", "tools.mjs"])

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

  assert.equal(pkg.version, "1.2.1", "当前发行版本号须保持 1.2.1")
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
  const skill = await readFile(path.join(projectRoot, sharedSkill), "utf8")
  const skillLines = skill.replace(/\r?\n$/, "").split(/\r?\n/)
  if (skillLines.length > 100) {
    console.warn(`[repository-contract] ${sharedSkill} 当前 ${skillLines.length} 行，已超过 100 行精简提醒线`)
  }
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

test("AGY 安装维护四处受管软链、两个实体技能及自包含 mcp_config.json，拒绝非受管冲突", async (t) => {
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
  }
  const expectedSkills = {
    "skills/team-work": "skills/team-work",
    "skills/agent-dispatch": "hosts/agy/skills/agent-dispatch",
  }
  const expectedBin = await realpath(path.join(projectRoot, "bin/tw-mcp.mjs"))
  async function assertMounted(dir, nodePath = process.execPath) {
    for (const container of [dir, path.join(dir, "skills")]) assert.ok((await lstat(container)).isDirectory())
    for (const [slot, source] of Object.entries(expected)) {
      assert.equal(await readlink(path.join(dir, slot)), await realpath(path.join(projectRoot, source)))
    }
    const skillsRoot = await realpath(path.join(dir, "skills"))
    for (const [slot, source] of Object.entries(expectedSkills)) {
      const dest = path.join(dir, slot)
      const sourceDir = path.join(projectRoot, source)
      assert.ok((await lstat(dest)).isDirectory(), `${slot} 必须是实体目录`)
      assert.equal(await realpath(dest), path.join(skillsRoot, path.basename(slot)))
      assert.ok((await lstat(path.join(dest, ".twr-managed-skill.json"))).isFile())
      const files = ["SKILL.md"]
      if (slot === "skills/team-work") {
        const references = (await readdir(path.join(sourceDir, "references"))).filter((name) => name.endsWith(".md"))
        assert.ok(references.length > 0)
        files.push(...references.map((name) => path.join("references", name)))
      }
      for (const file of files) {
        const installed = path.join(dest, file)
        assert.ok((await lstat(installed)).isFile(), `${slot}/${file} 必须是实体文件`)
        assert.equal(await realpath(installed), path.join(skillsRoot, path.basename(slot), file))
        assert.deepEqual(await readFile(installed), await readFile(path.join(sourceDir, file)))
      }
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
  await assertMounted(target)
  assert.equal(mounted.mounts.length, 4)
  assert.equal(mounted.mcpConfig.command, process.execPath)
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
  const oldSkillsTarget = path.join(tmp, "old-skill-links")
  await mkdir(path.join(oldSkillsTarget, "skills"), { recursive: true })
  const oldTeamWork = path.join(oldSkillsTarget, "skills/team-work")
  await symlink(path.join(projectRoot, expectedSkills["skills/team-work"]), oldTeamWork)
  await symlink(missing, path.join(oldSkillsTarget, "skills/agent-dispatch"))
  installAgyPlugin({ targetDir: oldSkillsTarget })
  await assertMounted(oldSkillsTarget)

  const unknownSkill = path.join(skills, "unmanaged-dangling")
  await symlink(missing, unknownSkill)
  const teamWork = path.join(skills, "team-work")
  const stale = path.join(teamWork, "references", "retired.md")
  await writeFile(stale, "已从安装源删除的参考资料")
  const staleDir = path.join(teamWork, "retired")
  await mkdir(staleDir)
  await symlink(userFile, path.join(staleDir, "notes.md"))
  const skillFile = path.join(teamWork, "SKILL.md")
  await rm(skillFile)
  await symlink(userFile, skillFile)
  await writeFile(path.join(skills, "agent-dispatch/SKILL.md"), "过期内容")
  installAgyPlugin({ targetDir: target, nodePath: "/custom/node" })
  await assertMounted(target, "/custom/node")
  await assert.rejects(lstat(stale), { code: "ENOENT" })
  await assert.rejects(lstat(staleDir), { code: "ENOENT" })
  assert.equal(await readlink(unknown), missing)
  assert.equal(await readlink(unknownSkill), missing)
  assert.equal(await readFile(userFile, "utf8"), "保留用户内容")

  const references = path.join(teamWork, "references")
  const externalReferences = path.join(tmp, "external-references")
  await rename(references, externalReferences)
  const externalFile = path.join(externalReferences, "user.md")
  await writeFile(externalFile, "保留外部资料")
  const externalEntries = (await readdir(externalReferences)).sort()
  await symlink(externalReferences, references)
  installAgyPlugin({ targetDir: target })
  assert.ok((await lstat(references)).isDirectory())
  await assertMounted(target)
  assert.deepEqual((await readdir(externalReferences)).sort(), externalEntries)
  assert.equal(await readFile(externalFile, "utf8"), "保留外部资料")

  for (const [name, slot, content, error] of [
    ["target-file", "", "不可覆盖", /拒绝覆盖非软链容器/],
    ["skills-file", "skills", "不可覆盖", /拒绝覆盖非软链容器/],
    ["managed-file", "plugin.json", "不可覆盖", /拒绝覆盖非软链受管位/],
    ["skill-file", "skills/agent-dispatch", "不可覆盖", /拒绝覆盖非软链受管位/],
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

test("AGY 安装拒绝技能目录的无效、错配与软链受管标记，且不改写现有内容", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "twr-agy-marker-"))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const validMarker = path.join(tmp, "valid-marker.json")
  await writeFile(validMarker, JSON.stringify({ managedBy: "team-work-runtime", version: 1, skill: "team-work" }))
  for (const [name, content] of [
    ["malformed", "{"],
    ["wrong-version", JSON.stringify({ managedBy: "team-work-runtime", version: 2, skill: "team-work" })],
    ["wrong-skill", JSON.stringify({ managedBy: "team-work-runtime", version: 1, skill: "agent-dispatch" })],
    ["symlink-marker", null],
  ]) {
    const target = path.join(tmp, name)
    const skillDir = path.join(target, "skills/team-work")
    await mkdir(skillDir, { recursive: true })
    const marker = path.join(skillDir, ".twr-managed-skill.json")
    if (content === null) await symlink(validMarker, marker)
    else await writeFile(marker, content)
    const skillFile = path.join(skillDir, "SKILL.md")
    await writeFile(skillFile, "保留用户技能")
    assert.throws(() => installAgyPlugin({ targetDir: target }), /拒绝覆盖非软链受管位/)
    assert.equal(await readFile(skillFile, "utf8"), "保留用户技能")
    if (content === null) assert.equal(await readlink(marker), validMarker)
    else assert.equal(await readFile(marker, "utf8"), content)
    await assert.rejects(lstat(path.join(target, "plugin.json")), { code: "ENOENT" })
  }
})

test("AGY 安装在改写任何目标前拒绝含软链或保留名的技能源", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "twr-agy-source-"))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const pkg = path.join(tmp, "pkg")
  const agy = path.join(pkg, "hosts/agy")
  const teamWork = path.join(pkg, "skills/team-work/SKILL.md")
  const agentDispatch = path.join(agy, "skills/agent-dispatch")
  for (const dir of ["bin", "skills/team-work", "hosts/agy/hooks", "hosts/agy/sidecars", "hosts/agy/skills/agent-dispatch/references"]) {
    await mkdir(path.join(pkg, dir), { recursive: true })
  }
  for (const file of ["bin/tw-mcp.mjs", "hosts/agy/plugin.json", "hosts/agy/hooks.json", "hosts/agy/skills/agent-dispatch/SKILL.md"]) {
    await writeFile(path.join(pkg, file), "夹具\n")
  }
  const installer = path.join(agy, "install.mjs")
  await copyFile(path.join(projectRoot, "hosts/agy/install.mjs"), installer)
  const { installAgyPlugin: install } = await import(pathToFileURL(installer).href)
  const target = path.join(tmp, "plugin")
  await writeFile(teamWork, "原技能\n")
  install({ targetDir: target })

  // 第二个技能的源无效时，第一个技能、既有链接及配置也不得被刷新。
  await writeFile(teamWork, "更新后的技能\n")
  const skillDest = path.join(target, "skills/team-work/SKILL.md")
  const hooks = path.join(target, "hooks")
  const oldHooks = path.join(tmp, "old-hooks")
  await rm(hooks)
  await symlink(oldHooks, hooks)
  const mcp = path.join(target, "mcp_config.json")
  const priorMcp = await readFile(mcp)
  const assertRejected = async (error) => {
    assert.throws(() => install({ targetDir: target, nodePath: "/custom/node" }), error)
    assert.equal(await readFile(skillDest, "utf8"), "原技能\n")
    assert.equal(await readlink(hooks), oldHooks)
    assert.deepEqual(await readFile(mcp), priorMcp)
  }

  const nestedLink = path.join(agentDispatch, "references/linked.md")
  await symlink(teamWork, nestedLink)
  await assertRejected(/技能源含保留名称或非普通文件\/目录.*linked\.md/)
  await rm(nestedLink)

  const reservedName = path.join(agentDispatch, ".TWR-MANAGED-SKILL.JSON")
  await writeFile(reservedName, "{}")
  await assertRejected(/技能源含保留名称或非普通文件\/目录.*\.TWR-MANAGED-SKILL\.JSON/)
  await rm(reservedName)

  const sourceParent = path.dirname(agentDispatch)
  const movedParent = path.join(tmp, "external-skills")
  await rename(sourceParent, movedParent)
  await symlink(movedParent, sourceParent)
  await assertRejected(/技能源父目录必须是实体目录/)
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
