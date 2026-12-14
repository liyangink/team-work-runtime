import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { access, readdir, readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { MCP_TOOL_NAMES } from "../hosts/mcp/server.mjs"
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

test("rules/ 出厂规则完整，hosts/dsh 零 MCP 耦合，hosts/mcp 工具数严格 <= 10，bin/tw-mcp 极薄", async () => {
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

  const dshDir = path.join(projectRoot, "hosts/dsh")
  const collectCodeFiles = async (dir) => {
    const entries = await readdir(dir, { withFileTypes: true })
    const out = []
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) out.push(...(await collectCodeFiles(full)))
      else if (ent.name.endsWith(".mjs") || ent.name.endsWith(".js")) out.push(full)
    }
    return out
  }
  const importPattern = /(?:import|from)\s+["']([^"']+)["']/g
  for (const file of await collectCodeFiles(dshDir)) {
    const content = await readFile(file, "utf8")
    for (const match of content.matchAll(importPattern)) {
      const spec = match[1]
      assert.equal(
        spec.includes("mcp") || spec.includes("sidecar") || spec.includes("@modelcontextprotocol"),
        false,
        `${path.relative(projectRoot, file)} 不得耦合 MCP/Sidecar 逻辑：${spec}`,
      )
    }
  }

  assert.equal(MCP_TOOL_NAMES.length <= 10, true)
  assert.equal(MCP_TOOL_NAMES.length, 10)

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
    "transport/",
  ])

  assert.equal(inv.schemaVersion, "4.0")
  assert.deepEqual(inv.sharedBuild, ["package.json"])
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
  const controlledRoots = ["bin", "core", "runtime", "transport", "hosts", "rules", "scripts", "tests"]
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
