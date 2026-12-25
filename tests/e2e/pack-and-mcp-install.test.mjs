// L2 发行包契约与真实 Stdio MCP 安装端到端验证。
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { lstatSync } from "node:fs"
import { copyFile, lstat, mkdtemp, mkdir, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"
import vm from "node:vm"

import { packForTest, verifyPollutedPackRejected } from "../../scripts/test-pack.mjs"

const projectRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)))

async function assertCopiedSkills(pluginDir, runtimeDir) {
  const skillsDir = path.join(pluginDir, "skills")
  assert.ok((await lstat(skillsDir)).isDirectory())
  const skillsRoot = await realpath(skillsDir)
  for (const [name, sourceSlot] of [
    ["team-work", "skills/team-work"],
    ["agent-dispatch", "hosts/agy/skills/agent-dispatch"],
  ]) {
    const dest = path.join(skillsDir, name)
    const source = path.join(runtimeDir, sourceSlot)
    assert.ok((await lstat(dest)).isDirectory())
    assert.equal(await realpath(dest), path.join(skillsRoot, name))
    const files = ["SKILL.md"]
    if (name === "team-work") {
      const references = (await readdir(path.join(source, "references"))).filter((entry) => entry.endsWith(".md"))
      assert.ok(references.length > 0)
      files.push(...references.map((file) => path.join("references", file)))
    }
    for (const file of files) {
      const destFile = path.join(dest, file)
      assert.ok((await lstat(destFile)).isFile())
      assert.equal(await realpath(destFile), path.join(skillsRoot, name, file))
      assert.deepEqual(await readFile(destFile), await readFile(path.join(source, file)))
    }
  }
}

function createJsonRpcClient(child) {
  let buffer = ""
  const pending = new Map()
  const handleLine = (line) => {
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg?.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`))
      else resolve(msg.result)
    }
  }
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8")
    let idx
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      handleLine(line)
    }
  })
  return {
    send(payload) {
      child.stdin.write(`${JSON.stringify(payload)}\n`)
    },
    request(id, method, params = {}) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`MCP stdio 请求超时 (${method})`))
        }, 10_000)
        pending.set(id, {
          resolve: (val) => {
            clearTimeout(timer)
            resolve(val)
          },
          reject: (err) => {
            clearTimeout(timer)
            reject(err)
          },
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
      })
    },
  }
}

async function withNodeChild(args, options, run) {
  const child = spawn(process.execPath, args, {
    ...options, stdio: ["pipe", "pipe", "pipe"], timeout: 30_000, killSignal: "SIGKILL",
  })
  let diagnostics = ""
  child.stderr.on("data", (chunk) => { diagnostics += chunk.toString("utf8") })
  child.on("error", (err) => { diagnostics += String(err) })
  const exited = new Promise((resolve) => child.once("close", (code, signal) => resolve({ code, signal })))
  try {
    await run(child, () => diagnostics)
    assert.deepEqual(await exited, { code: 0, signal: null }, diagnostics)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await exited
  }
}

async function verifySidecar(pluginDir, env) {
  const cwd = path.join(pluginDir, "sidecars/twr-wakeup")
  const socketPaths = [env.TWR_WAKE_SOCKET, env.TWR_RPC_SOCKET]
  const wakeLog = path.join(env.TWR_LOG_DIR, "agy-wakeup.jsonl")
  await withNodeChild(["index.mjs"], { cwd, env }, async (child, diagnostics) => {
    child.stdout.resume()
    const deadline = Date.now() + 10_000
    while (true) {
      assert.equal(child.exitCode, null, diagnostics())
      assert.equal(child.signalCode, null, diagnostics())
      const sockets = socketPaths.map((file) => lstatSync(file, { throwIfNoEntry: false }))
      if (sockets.every((st) => st?.isSocket())) {
        // bind 先创建 socket；等 RPC 启动记录真正落盘后再发 SIGTERM，避免抢在关闭处理器之前。
        const log = await readFile(wakeLog, "utf8").catch((err) => {
          if (err.code !== "ENOENT") throw err
          return ""
        })
        if (log.includes('"event":"rpc-sidecar-started"')) break
      }
      assert.ok(Date.now() < deadline, `Sidecar 未完成 Wake 与 RPC 双 socket 启动：${diagnostics()}`)
      await delay(25)
    }
    assert.equal(child.kill("SIGTERM"), true, diagnostics())
  })
  for (const socket of socketPaths) await assert.rejects(lstat(socket), { code: "ENOENT" })
}

async function withStdio(server, hostArgs, options, installedPkg, toolNames, check) {
  await withNodeChild([server, ...hostArgs], options, async (child) => {
    const rpc = createJsonRpcClient(child)
    const initRes = await rpc.request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "pack-e2e", version: "1.0.0" },
    })
    assert.equal(initRes.serverInfo?.version, installedPkg.version)
    rpc.send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })

    const listRes = await rpc.request(2, "tools/list")
    assert.deepEqual(listRes.tools.map((tool) => tool.name), toolNames)
    assert.equal(listRes.tools.length, 8)
    const resList = await rpc.request(3, "resources/list")
    assert.ok(Array.isArray(resList.resources) && resList.resources.length >= 1)
    const resRead = await rpc.request(4, "resources/read", { uri: resList.resources[0].uri })
    assert.match(resRead.contents?.[0]?.text ?? "", /<!DOCTYPE html>/i)

    let id = 4
    await check((name, args = {}) => rpc.request(++id, "tools/call", { name, arguments: args }), initRes.instructions)
    child.stdin.end()
  })
}

test("L2 发布清单、AGY 拼装与 Hook/Sidecar、双模式 MCP Stdio 实测", async () => {
  const tmpDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "twr-v4-mcp-e2e-")))
  const installDir = path.join(tmpDir, "installed-pkg")
  const isoHome = path.join(tmpDir, "home")
  const workProj = path.join(tmpDir, "proj")
  try {
    // 1. 核对 pack 清单；单跑的普通与污染 pack 均使用临时缓存，正式 release 则复用回执。
    const packEnv = { ...process.env, npm_config_cache: path.join(tmpDir, "npm-cache") }
    const pack = packForTest(projectRoot, packEnv)
    const packedSet = new Set(pack.files.map((f) => f.path))
    const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"))
    const reviewModules = [
      ["runtime/review-policy.mjs", "reviewChain"],
      ["hosts/dsh/member-message-guard.mjs", "createMemberMessageGuard"],
    ]

    assert.equal(pkg.bin?.tw, undefined, "v4 禁止保留旧 tw CLI 入口")
    assert.equal(pkg.bin?.["tw-mcp"], "bin/tw-mcp.mjs")
    assert.equal(pkg.main, "./hosts/dsh/index.mjs")
    for (const expTarget of Object.values(pkg.exports ?? {})) {
      const rel = String(expTarget).replace(/^\.\//, "")
      assert.ok(packedSet.has(rel), `exports 目标必须在发布包内：${rel}`)
    }
    assert.ok(packedSet.has(pkg.bin["tw-mcp"]))
    for (const required of ["skills/team-work/SKILL.md", "hosts/agy/mcp-adapter.mjs", "hosts/agy/install.mjs", "hosts/agy/install.sh"]) {
      assert.ok(packedSet.has(required), `发布包缺少 ${required}`)
    }
    for (const [rel] of reviewModules) assert.ok(packedSet.has(rel), `发布包缺少 ${rel}`)
    assert.ok(!packedSet.has("hosts/agy/skills/team-work/SKILL.md"))

    if (!process.env.TWR_TEST_PACK_RECEIPT) {
      const pollRes = verifyPollutedPackRejected(projectRoot, packEnv)
      assert.equal(pollRes.rejected, true)
    }

    // 2. 构建完全脱离仓库源码的独立安装副本（仅复制 pack.files 中的文件）。
    await mkdir(installDir, { recursive: true })
    await mkdir(isoHome, { recursive: true })
    await mkdir(workProj, { recursive: true })
    for (const fileEntry of pack.files) {
      const srcPath = path.join(projectRoot, fileEntry.path)
      const destPath = path.join(installDir, fileEntry.path)
      await mkdir(path.dirname(destPath), { recursive: true })
      await copyFile(srcPath, destPath)
    }
    await symlink(path.join(projectRoot, "node_modules"), path.join(installDir, "node_modules"), "dir")

    // 从实际打包清单安装并装载，不能让源码树已有模块掩盖漏包。
    for (const [rel, exportName] of reviewModules) {
      const installedModule = path.join(installDir, rel)
      assert.ok((await lstat(installedModule)).isFile(), `安装副本缺少实体文件 ${rel}`)
      assert.equal(await realpath(installedModule), installedModule)
      const loaded = await import(pathToFileURL(installedModule).href)
      assert.equal(typeof loaded[exportName], "function", `${rel} 缺少导出 ${exportName}`)
    }

    // 从独立安装副本读取包内清单、badge.js 与 MCP 工具列表
    const installedPkg = JSON.parse(await readFile(path.join(installDir, "package.json"), "utf8"))
    const badgeCode = await readFile(path.join(installDir, "hosts/dsh/client/badge.js"), "utf8")
    assert.doesNotThrow(() => new vm.Script(badgeCode, { filename: "hosts/dsh/client/badge.js" }))

    const agyPlugin = JSON.parse(await readFile(path.join(installDir, "hosts/agy/plugin.json"), "utf8"))
    assert.equal(agyPlugin.version, installedPkg.version)
    assert.ok(packedSet.has("hosts/agy/hooks/record-conv.mjs"))
    assert.ok(packedSet.has("hosts/agy/hooks/stop-guard.mjs"))
    const agyMcp = JSON.parse(await readFile(path.join(installDir, "hosts/agy/mcp_config.json"), "utf8"))
    const agyMcpEntry = agyMcp.mcpServers?.["team-work-runtime"]
    assert.equal(agyMcpEntry?.command, "tw-mcp")
    assert.deepEqual(agyMcpEntry?.args, ["--host", "agy"])
    const sidecarJson = JSON.parse(
      await readFile(path.join(installDir, "hosts/agy/sidecars/twr-wakeup/sidecar.json"), "utf8"),
    )
    assert.equal(sidecarJson.command, "node")
    assert.deepEqual(sidecarJson.args, ["index.mjs"])
    assert.ok(packedSet.has("hosts/agy/sidecars/twr-wakeup/index.mjs"))

    const { MCP_TOOL_NAMES: installedToolNames } = await import(
      pathToFileURL(path.join(installDir, "hosts/mcp/server.mjs")).href
    )

    // 3. 隔离所有宿主路径，从旧整目录软链升级，再从拼装目录启动真实 Hook 与 Sidecar。
    const childEnv = {
      PATH: process.env.PATH ?? "",
      HOME: isoHome,
      USERPROFILE: isoHome,
      TWR_ACP_SOCKET: path.join(tmpDir, "dsh.sock"),
      TWR_WAKE_SOCKET: path.join(tmpDir, "wake.sock"),
      TWR_RPC_SOCKET: path.join(tmpDir, "rpc.sock"),
      TWR_AGY_STATIONS_PATH: path.join(isoHome, ".team-work", "agy-stations.json"),
      TWR_RUNTIME_SETTINGS_PATH: path.join(isoHome, ".team-work", "mcp", "runtime-settings.json"),
      TWR_CONV_MAP_PATH: path.join(isoHome, ".team-work", "agy-conv-map.json"),
      TWR_MEMBER_CONVS_PATH: path.join(isoHome, ".team-work", "mcp", "member-convs.json"),
      TWR_DIRECT_CALL_BIND_PATH: path.join(isoHome, ".team-work", "mcp", "direct-call-bind.json"),
      TWR_PANEL_STATE_PATH: path.join(isoHome, ".team-work", "mcp", "twr-panel-state.json"),
      TWR_STOP_STATE_PATH: path.join(isoHome, ".team-work", "mcp", "agy-stop-state.json"),
      TWR_LOG_DIR: path.join(isoHome, ".team-work", "logs"),
    }
    const pluginDir = path.join(tmpDir, "agy-plugin")
    const agyDir = path.join(installDir, "hosts/agy")
    await symlink(agyDir, pluginDir, "dir")
    const installer = path.join(agyDir, "install.mjs")
    const linkedInstaller = path.join(tmpDir, "agy-install.mjs")
    await symlink(installer, linkedInstaller)
    const install = (entry, ...args) => spawnSync(process.execPath, [entry, ...args], {
      cwd: tmpDir, env: childEnv, encoding: "utf8", timeout: 15_000,
    })
    for (const args of [[installer, "--target", pluginDir], [linkedInstaller, `--target=${pluginDir}`]]) {
      const res = install(...args)
      assert.equal(res.status, 0, res.stderr || String(res.error ?? ""))
      assert.match(res.stdout, /AGY 插件已挂载到/)
      assert.ok(res.stdout.includes(pluginDir))
      assert.match(res.stdout, /skills\/team-work（实体拷贝/)
      assert.match(res.stdout, /skills\/agent-dispatch（实体拷贝/)
      assert.match(res.stdout, /mcp_config\.json ->/)
      assert.match(res.stdout, /共配置 4 处受管软链、2 处受管技能实体拷贝与 1 份 mcp_config\.json/)
      assert.match(res.stdout, /请重启 AGY/)
      assert.ok((await lstat(pluginDir)).isDirectory())
      for (const name of ["plugin.json", "hooks.json", "hooks", "sidecars"]) {
        assert.equal(await readlink(path.join(pluginDir, name)), path.join(agyDir, name))
      }
      await assertCopiedSkills(pluginDir, installDir)
      assert.ok((await lstat(path.join(pluginDir, "mcp_config.json"))).isFile())
    }
    const generatedMcp = JSON.parse(await readFile(path.join(pluginDir, "mcp_config.json"), "utf8"))
    const generatedAgyEntry = generatedMcp.mcpServers?.["team-work-runtime"]
    assert.equal(generatedAgyEntry?.command, process.execPath)
    assert.deepEqual(generatedAgyEntry?.args, [await realpath(path.join(installDir, installedPkg.bin["tw-mcp"])), "--host", "agy"])
    const conflict = path.join(tmpDir, "agy-user-file")
    await writeFile(conflict, "不可覆盖")
    const refused = install(installer, "--target", conflict)
    assert.equal(refused.status, 1)
    assert.match(refused.stderr, /拒绝覆盖非软链容器/)
    assert.equal(await readFile(conflict, "utf8"), "不可覆盖")
    for (const args of [["--target"], ["--target="], ["--unknown"]]) {
      const invalid = install(installer, ...args)
      assert.equal(invalid.status, 1)
      assert.match(invalid.stderr, /用法/)
    }
    for (const skill of ["team-work", "agent-dispatch"]) {
      const name = new RegExp(`^---\\r?\\nname: ${skill}\\r?\\n`)
      assert.match(await readFile(path.join(pluginDir, "skills", skill, "SKILL.md"), "utf8"), name)
    }
    const agyHooks = JSON.parse(await readFile(path.join(pluginDir, "hooks.json"), "utf8"))
    const preHookCmd = agyHooks["twr-record-conversation"]?.PreToolUse?.[0]?.hooks?.[0]?.command
    assert.equal(preHookCmd, "node ./hooks/record-conv.mjs")
    const stopHooks = agyHooks["twr-stop-guard"]?.Stop
    assert.deepEqual(stopHooks, [{ type: "command", command: "node ./hooks/stop-guard.mjs", timeout: 5 }])
    const [, ...stopHookArgs] = stopHooks[0].command.split(/\s+/)
    const stopRes = spawnSync(process.execPath, stopHookArgs, {
      cwd: pluginDir,
      env: childEnv,
      input: JSON.stringify({ conversationId: "unmanaged-e2e", fullyIdle: true, terminationReason: "NO_TOOL_CALL" }),
      encoding: "utf8",
      timeout: stopHooks[0].timeout * 1000,
    })
    assert.equal(stopRes.status, 0, stopRes.stderr || String(stopRes.error ?? ""))
    assert.equal(stopRes.stdout.trim(), '{"decision":"allow"}')
    await assert.rejects(lstat(childEnv.TWR_STOP_STATE_PATH), { code: "ENOENT" })
    await verifySidecar(pluginDir, childEnv)

    // 4. 从同一安装副本真实启动 AGY 与通用模式，分别检查握手、工具和权限。
    const server = path.join(installDir, installedPkg.bin["tw-mcp"])
    const options = { cwd: workProj, env: childEnv }
    const submitArgs = {
      projectRoot: workProj,
      taskId: "mcp-e2e-task",
      unitId: "u-mcp",
      status: "completed",
      summary: "无会话身份的测试交卷",
    }
    async function assertUnauthenticatedSubmit(call) {
      const res = await call("tw-submit", submitArgs)
      assert.equal(res.isError, true, JSON.stringify(res))
      assert.equal(res.structuredContent?.code, "MISSING_CALLER_SESSION")
    }
    await withStdio(generatedAgyEntry.args[0], generatedAgyEntry.args.slice(1), options, installedPkg, installedToolNames, async (call, instructions) => {
      assert.match(instructions, /Sidecar.*watchUrl/)
      // 没有 Hook 绑定时，成员不能交卷；普通 Lead 的拓扑操作仍可用。
      await assertUnauthenticatedSubmit(call)
      const anonUnitRes = await call("tw-unit", {
        projectRoot: workProj,
        taskId: "mcp-e2e-anon-task",
        action: "add",
        unit: { id: "u-anon", title: "轻量默认放行验证包", kind: "code", station: "builder", writeScope: ["src/"] },
      })
      assert.equal(anonUnitRes.structuredContent?.ok, true, JSON.stringify(anonUnitRes))

      const unitArgs = {
        projectRoot: workProj,
        taskId: submitArgs.taskId,
        action: "add",
        unit: { id: "u-mcp", title: "Stdio MCP 验证包", kind: "code", station: "builder", writeScope: ["src/"] },
      }
      const [, ...hookArgs] = preHookCmd.split(/\s+/)
      const hookRes = spawnSync(process.execPath, hookArgs, {
        cwd: pluginDir,
        env: childEnv,
        input: JSON.stringify({ conversationId: "lead-mcp-e2e", toolCall: { name: "tw-unit", args: unitArgs } }),
        encoding: "utf8",
        timeout: 15_000,
      })
      assert.equal(hookRes.status, 0, hookRes.stderr || hookRes.stdout)
      const hookOut = JSON.parse(hookRes.stdout.trim())
      assert.equal(hookOut.decision, "allow", hookRes.stdout)
      const readCallBindings = async () => JSON.parse(await readFile(childEnv.TWR_DIRECT_CALL_BIND_PATH, "utf8")).queues
      const bindings = await readCallBindings()
      assert.deepEqual(Object.values(bindings).flat().map((entry) => entry.conversationId), ["lead-mcp-e2e"])

      const unitRes = await call("tw-unit", unitArgs)
      assert.equal(unitRes.structuredContent.ok, true, JSON.stringify(unitRes))
      assert.deepEqual(await readCallBindings(), {})

      const boardRes = await call("tw-board", { projectRoot: workProj, taskId: submitArgs.taskId })
      assert.equal(boardRes.structuredContent.ok, true, JSON.stringify(boardRes))
      assert.match(boardRes.structuredContent.markdown ?? "", /u-mcp/)
    })

    await withStdio(server, [], options, installedPkg, installedToolNames, async (call, instructions) => {
      assert.match(instructions, /通用模式无主动唤醒推送.*手动调用 tw-board 或 agent-status 查询一次/)
      assert.match(instructions, /严禁循环轮询/)
      for (const [name, args] of [["tw-config-open", {}], ["tw-app-config", { action: "get" }]]) {
        const state = (await call(name, args)).structuredContent
        assert.equal(state?.ok, true)
        assert.equal(state.readOnlyMode, true)
      }
      const save = await call("tw-app-config", { action: "save", config: {} })
      assert.equal(save.isError, true)
      assert.equal(save.structuredContent?.code, "HOST_CONFIG_UNSUPPORTED")
      await assertUnauthenticatedSubmit(call)
    })

    // 5. 离线校验 hosts/agy/install.sh：本地 Git 源拉取、升级及安全拒覆盖反例。
    const repoDir = path.join(tmpDir, "git-repo")
    const isoRuntime = path.join(tmpDir, "iso-runtime")
    const isoPlugin = path.join(tmpDir, "iso-agy-plugin")
    for (const fileEntry of pack.files) {
      const srcPath = path.join(projectRoot, fileEntry.path)
      const destPath = path.join(repoDir, fileEntry.path)
      await mkdir(path.dirname(destPath), { recursive: true })
      await copyFile(srcPath, destPath)
    }
    const gitEnv = {
      ...childEnv,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${childEnv.PATH}`,
      GIT_AUTHOR_NAME: "TWR Test",
      GIT_AUTHOR_EMAIL: "twr-test@example.com",
      GIT_COMMITTER_NAME: "TWR Test",
      GIT_COMMITTER_EMAIL: "twr-test@example.com",
    }
    const runGit = (cwd, args) => {
      const res = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8", timeout: 15_000 })
      assert.equal(res.status, 0, res.stderr || res.stdout)
      return res.stdout.trim()
    }
    const retiredReference = "skills/team-work/references/retired-fixture.md"
    const activeSkill = "skills/team-work/SKILL.md"
    await writeFile(path.join(repoDir, retiredReference), "# 第一版参考资料\n")
    runGit(repoDir, ["init", "-q", "-b", "main"])
    runGit(repoDir, ["add", "-A"])
    runGit(repoDir, ["commit", "-q", "-m", "init snapshot"])
    const commit1 = runGit(repoDir, ["rev-parse", "HEAD"])

    const installSh = path.join(installDir, "hosts/agy/install.sh")
    const runInstallSh = (args) => spawnSync("bash", [installSh, ...args], {
      cwd: tmpDir, env: gitEnv, encoding: "utf8", timeout: 20_000,
    })
    const repoUrl = pathToFileURL(repoDir).href

    const helpRes = runInstallSh(["--help"])
    assert.equal(helpRes.status, 0, helpRes.stderr)
    assert.match(helpRes.stdout, /用法/)

    const badArgRes = runInstallSh(["--unknown-flag"])
    assert.equal(badArgRes.status, 1)
    assert.match(badArgRes.stderr, /未知参数/)

    const nonGitDir = path.join(tmpDir, "non-git-dir")
    await mkdir(nonGitDir, { recursive: true })
    const nonGitRes = runInstallSh(["--repo", repoUrl, "--ref", "main", "--runtime-dir", nonGitDir, "--target", isoPlugin])
    assert.equal(nonGitRes.status, 1)
    assert.match(nonGitRes.stderr, /不是 Git 仓库/)

    const shRes1 = runInstallSh(["--repo", repoUrl, "--ref", "main", "--runtime-dir", isoRuntime, "--target", isoPlugin])
    assert.equal(shRes1.status, 0, shRes1.stderr || shRes1.stdout)
    assert.equal(runGit(isoRuntime, ["rev-parse", "HEAD"]), commit1)
    await assertCopiedSkills(isoPlugin, isoRuntime)
    const shMcp1 = JSON.parse(await readFile(path.join(isoPlugin, "mcp_config.json"), "utf8"))
    assert.equal(shMcp1.mcpServers?.["team-work-runtime"]?.command, process.execPath)
    assert.deepEqual(shMcp1.mcpServers?.["team-work-runtime"]?.args, [await realpath(path.join(isoRuntime, "bin/tw-mcp.mjs")), "--host", "agy"])

    await writeFile(path.join(repoDir, "README.md"), "# updated in local repo\n", "utf8")
    const activeSkillPath = path.join(repoDir, activeSkill)
    await writeFile(activeSkillPath, `${await readFile(activeSkillPath, "utf8")}\n升级夹具。\n`)
    runGit(repoDir, ["rm", retiredReference])
    runGit(repoDir, ["add", "README.md", activeSkill])
    runGit(repoDir, ["commit", "-q", "-m", "second snapshot"])
    const commit2 = runGit(repoDir, ["rev-parse", "HEAD"])
    assert.notEqual(commit2, commit1)

    const shRes2 = runInstallSh(["--repo", repoUrl, "--ref", "main", "--runtime-dir", isoRuntime, "--target", isoPlugin])
    assert.equal(shRes2.status, 0, shRes2.stderr || shRes2.stdout)
    assert.equal(runGit(isoRuntime, ["rev-parse", "HEAD"]), commit2)
    await assertCopiedSkills(isoPlugin, isoRuntime)
    await assert.rejects(lstat(path.join(isoPlugin, retiredReference)), { code: "ENOENT" })

    await writeFile(path.join(isoRuntime, "README.md"), "# dirty local change\n", "utf8")
    const dirtyRes = runInstallSh(["--repo", repoUrl, "--ref", "main", "--runtime-dir", isoRuntime, "--target", isoPlugin])
    assert.equal(dirtyRes.status, 1)
    assert.match(dirtyRes.stderr, /未提交本地改动/)
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
})
