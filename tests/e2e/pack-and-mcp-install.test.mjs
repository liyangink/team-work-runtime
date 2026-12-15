// L2 发行包契约与真实 Stdio MCP 安装端到端验证。
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { copyFile, mkdtemp, mkdir, readFile, realpath, rm, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import vm from "node:vm"

import { packForTest, verifyPollutedPackRejected } from "../../scripts/test-pack.mjs"

const projectRoot = path.resolve(fileURLToPath(new URL("../../", import.meta.url)))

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

test("L2 发布清单入口契约、独立安装副本、真实 hooks.json 与 tw-mcp Stdio 子进程端到端实测", async () => {
  // 1. 核对 pack 清单（release 模式下严格复用当轮普通 pack，单跑时执行 collectPack + 污染反例）
  const pack = packForTest(projectRoot)
  const packedSet = new Set(pack.files.map((f) => f.path))
  const pkg = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"))

  assert.equal(pkg.bin?.tw, undefined, "v4 禁止保留旧 tw CLI 入口")
  assert.equal(pkg.bin?.["tw-mcp"], "bin/tw-mcp.mjs")
  assert.equal(pkg.main, "./hosts/dsh/index.mjs")
  for (const expTarget of Object.values(pkg.exports ?? {})) {
    const rel = String(expTarget).replace(/^\.\//, "")
    assert.ok(packedSet.has(rel), `exports 目标必须在发布包内：${rel}`)
  }
  assert.ok(packedSet.has(pkg.bin["tw-mcp"]))

  if (!process.env.TWR_TEST_PACK_RECEIPT) {
    const pollRes = verifyPollutedPackRejected(projectRoot)
    assert.equal(pollRes.rejected, true)
  }

  // 2. 构建完全脱离仓库源码的独立打包安装副本（仅复制 pack.files 全部 52 项文件）
  const tmpDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "twr-v4-mcp-e2e-")))
  const installDir = path.join(tmpDir, "installed-pkg")
  const isoHome = path.join(tmpDir, "home")
  const workProj = path.join(tmpDir, "proj")
  await mkdir(installDir, { recursive: true })
  await mkdir(isoHome, { recursive: true })
  await mkdir(workProj, { recursive: true })

  let child = null
  try {
    for (const fileEntry of pack.files) {
      const srcPath = path.join(projectRoot, fileEntry.path)
      const destPath = path.join(installDir, fileEntry.path)
      await mkdir(path.dirname(destPath), { recursive: true })
      await copyFile(srcPath, destPath)
    }
    await symlink(path.join(projectRoot, "node_modules"), path.join(installDir, "node_modules"), "dir")

    // 从独立安装副本读取包内清单、badge.js 与 MCP 工具列表
    const installedPkg = JSON.parse(await readFile(path.join(installDir, "package.json"), "utf8"))
    const badgeCode = await readFile(path.join(installDir, "hosts/dsh/client/badge.js"), "utf8")
    assert.doesNotThrow(() => new vm.Script(badgeCode, { filename: "hosts/dsh/client/badge.js" }))

    const agyPlugin = JSON.parse(await readFile(path.join(installDir, "hosts/agy/plugin.json"), "utf8"))
    assert.equal(agyPlugin.version, installedPkg.version)
    const agyHooks = JSON.parse(await readFile(path.join(installDir, "hosts/agy/hooks.json"), "utf8"))
    const preHookCmd = agyHooks["twr-record-conversation"]?.PreToolUse?.[0]?.hooks?.[0]?.command
    assert.ok(typeof preHookCmd === "string" && preHookCmd.trim(), "hooks.json 缺少 PreToolUse 命令声明")
    assert.ok(packedSet.has("hosts/agy/hooks/record-conv.mjs"))
    const agyMcp = JSON.parse(await readFile(path.join(installDir, "hosts/agy/mcp_config.json"), "utf8"))
    assert.equal(agyMcp.mcpServers?.["team-work-runtime"]?.command, "tw-mcp")
    const sidecarJson = JSON.parse(
      await readFile(path.join(installDir, "hosts/agy/sidecars/twr-wakeup/sidecar.json"), "utf8"),
    )
    assert.equal(sidecarJson.args?.[0], "index.mjs")
    assert.ok(packedSet.has("hosts/agy/sidecars/twr-wakeup/index.mjs"))

    const { MCP_TOOL_NAMES: installedToolNames } = await import(
      pathToFileURL(path.join(installDir, "hosts/mcp/server.mjs")).href
    )

    // 3. 从独立安装副本启动真实 bin/tw-mcp.mjs Stdio 子进程并运行端到端 JSON-RPC 会话
    const childEnv = {
      ...process.env,
      HOME: isoHome,
      USERPROFILE: isoHome,
      TWR_AGY_STATIONS_PATH: path.join(isoHome, ".team-work", "agy-stations.json"),
      TWR_RUNTIME_SETTINGS_PATH: path.join(isoHome, ".team-work", "mcp", "runtime-settings.json"),
      TWR_CONV_MAP_PATH: path.join(isoHome, ".team-work", "agy-conv-map.json"),
      TWR_MEMBER_CONVS_PATH: path.join(isoHome, ".team-work", "mcp", "member-convs.json"),
      TWR_DIRECT_CALL_BIND_PATH: path.join(isoHome, ".team-work", "mcp", "direct-call-bind.json"),
      TWR_PANEL_STATE_PATH: path.join(isoHome, ".team-work", "mcp", "twr-panel-state.json"),
      TWR_LOG_DIR: path.join(isoHome, ".team-work", "logs"),
    }
    delete childEnv.ANTIGRAVITY_CONVERSATION_ID

    child = spawn(process.execPath, [path.join(installDir, installedPkg.bin["tw-mcp"])], {
      cwd: workProj,
      env: childEnv,
      stdio: ["pipe", "pipe", "pipe"],
    })

    let stderrText = ""
    child.stderr.on("data", (d) => {
      stderrText += d.toString("utf8")
    })
    const exitPromise = new Promise((resolve) => child.once("exit", (code, sig) => resolve({ code, sig })))

    const rpc = createJsonRpcClient(child)
    const initRes = await rpc.request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "pack-e2e", version: "1.0.0" },
    })
    assert.equal(initRes.serverInfo?.version, installedPkg.version)
    rpc.send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })

    const listRes = await rpc.request(2, "tools/list")
    const toolNames = listRes.tools.map((t) => t.name)
    assert.deepEqual(toolNames, installedToolNames)
    assert.equal(toolNames.length, 8)

    const resList = await rpc.request(3, "resources/list")
    assert.ok(Array.isArray(resList.resources) && resList.resources.length >= 1)
    const uiUri = resList.resources[0].uri
    const resRead = await rpc.request(4, "resources/read", { uri: uiUri })
    assert.match(resRead.contents?.[0]?.text ?? "", /<!DOCTYPE html>/i)

    const unitArgs = {
      projectRoot: workProj,
      taskId: "mcp-e2e-task",
      action: "add",
      unit: { id: "u-mcp", title: "Stdio MCP 验证包", kind: "code", station: "builder", writeScope: ["src/"] },
    }
    // 1) 未经过 Hook 写绑定时：tw-submit 仍严格拦截 MISSING_CALLER_SESSION；tw-unit 按轻量显式身份默认 Lead 放行
    const unauthSubmitRes = await rpc.request(5, "tools/call", {
      name: "tw-submit",
      arguments: {
        projectRoot: workProj,
        taskId: "mcp-e2e-task",
        unitId: "u-mcp",
        status: "completed",
        summary: "unauth",
      },
    })
    assert.equal(unauthSubmitRes.isError, true, JSON.stringify(unauthSubmitRes))
    assert.equal(unauthSubmitRes.structuredContent?.code, "MISSING_CALLER_SESSION")

    const anonUnitRes = await rpc.request(6, "tools/call", {
      name: "tw-unit",
      arguments: {
        projectRoot: workProj,
        taskId: "mcp-e2e-anon-task",
        action: "add",
        unit: { id: "u-anon", title: "轻量默认放行验证包", kind: "code", station: "builder", writeScope: ["src/"] },
      },
    })
    assert.equal(anonUnitRes.structuredContent?.ok, true, JSON.stringify(anonUnitRes))

    // 2) 严格按 installDir/hosts/agy/hooks.json 声明真实启动 PreToolUse Hook 子进程记录调用绑定
    const cmdTokens = preHookCmd.trim().split(/\s+/)
    const hookExe = cmdTokens[0] === "node" ? process.execPath : cmdTokens[0]
    const hookArgs = cmdTokens.slice(1)
    const hookRes = spawnSync(hookExe, hookArgs, {
      cwd: path.join(installDir, "hosts/agy"),
      env: childEnv,
      input: JSON.stringify({
        conversationId: "lead-mcp-e2e",
        toolCall: { name: "tw-unit", args: unitArgs },
      }),
      encoding: "utf8",
      timeout: 15_000,
    })
    assert.equal(hookRes.status, 0, hookRes.stderr || hookRes.stdout)
    const hookOut = JSON.parse(hookRes.stdout.trim())
    assert.equal(hookOut.decision, "allow", hookRes.stdout)

    const unitRes = await rpc.request(7, "tools/call", {
      name: "tw-unit",
      arguments: unitArgs,
    })
    assert.equal(unitRes.structuredContent.ok, true, JSON.stringify(unitRes))

    const boardRes = await rpc.request(8, "tools/call", {
      name: "tw-board",
      arguments: { projectRoot: workProj, taskId: "mcp-e2e-task" },
    })
    assert.equal(boardRes.structuredContent.ok, true, JSON.stringify(boardRes))
    assert.match(boardRes.structuredContent.markdown ?? "", /u-mcp/)

    child.stdin.end()
    const { code, sig } = await exitPromise
    assert.equal(sig, null, stderrText)
    assert.equal(code, 0, stderrText)
  } finally {
    if (child && child.exitCode === null) {
      try {
        child.kill("SIGKILL")
      } catch {}
    }
    await rm(tmpDir, { recursive: true, force: true })
  }
})
