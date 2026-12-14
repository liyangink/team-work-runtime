import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { collectEvents } from "./test-events.mjs"
import { collectPack, digest, verifyPollutedPackRejected } from "./test-pack.mjs"
import { select, validateLayout } from "./test-plan.mjs"

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)))

function treeDigestForInventory(repoRoot) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"))
  const inv = JSON.parse(fs.readFileSync(path.join(repoRoot, "docs/file-inventory.json"), "utf8"))
  const rows = [
    ["package.json", fs.statSync(path.join(repoRoot, "package.json")).size],
    ["docs/file-inventory.json", fs.statSync(path.join(repoRoot, "docs/file-inventory.json")).size],
  ]
  for (const rel of inv.newImplementation) {
    if (pkg.files.some((p) => (p.endsWith("/") ? rel.startsWith(p) : rel === p))) {
      const full = path.join(repoRoot, rel)
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        rows.push([rel, fs.statSync(full).size])
      }
    }
  }
  return digest(rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))
}

function assertValidPhysicalHost(dshHost) {
  assert.ok(typeof dshHost === "string" && dshHost.trim(), "L2 e2e / release 严格模式必须显式指定 DSH_TEST_HOST")
  const resolved = path.resolve(dshHost.trim())
  const pkgPath = path.join(resolved, "package.json")
  assert.ok(fs.existsSync(pkgPath), `DSH_TEST_HOST 缺少 package.json：${resolved}`)
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"))
  assert.equal(pkg.name, "@deepseek-ai/dsh", `DSH_TEST_HOST 必须指向 @deepseek-ai/dsh，实际为 ${pkg.name}`)
}

async function verifySandboxNetworkBlocked() {
  await new Promise((resolve, reject) => {
    let settled = false
    const sock = net.createConnection({ host: "192.0.2.1", port: 9 })
    const finish = (fn, err) => {
      if (settled) return
      settled = true
      try {
        sock.destroy()
      } catch {}
      fn(err)
    }
    sock.setTimeout(1500)
    sock.once("error", (err) => {
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        finish(resolve)
      } else {
        finish(reject, new Error(`隔离沙箱拒网探测未按预期拦截（期望 EPERM/EACCES，实际为 ${err?.code ?? err?.message}）`))
      }
    })
    sock.once("connect", () => {
      finish(reject, new Error("L2 e2e / release 严格模式检测到未启用外网拒绝，拒绝继续运行"))
    })
    sock.once("timeout", () => {
      finish(reject, new Error("L2 e2e / release 严格模式外网探测超时而非被沙箱拦截"))
    })
  })
}

async function assertIsolationActive(mode) {
  assert.equal(process.platform, "darwin", `L2 ${mode} 严格模式要求在 macOS (darwin) 隔离沙箱运行`)
  assert.equal(
    process.env.TWR_TEST_ISOLATION_SANDBOX,
    "darwin-seatbelt",
    `L2 ${mode} --isolated 必须经由 sandbox-exec 隔离器启动（缺少 TWR_TEST_ISOLATION_SANDBOX）`,
  )

  const homeEnv = process.env.HOME
  const isoHomeEnv = process.env.TWR_TEST_ISOLATION_HOME
  assert.ok(typeof homeEnv === "string" && homeEnv.trim(), `L2 ${mode} --isolated 缺少隔离 HOME`)
  assert.ok(typeof isoHomeEnv === "string" && isoHomeEnv.trim(), `L2 ${mode} --isolated 缺少 TWR_TEST_ISOLATION_HOME`)

  const realUserHome = fs.realpathSync(os.userInfo().homedir)
  const realTmp = fs.realpathSync(os.tmpdir())
  const realHome = fs.realpathSync(homeEnv)
  const realIsoHome = fs.realpathSync(isoHomeEnv)

  assert.notEqual(realHome, realUserHome, `L2 ${mode} --isolated 禁止直接挂载宿主真实 HOME`)
  assert.equal(realHome, realIsoHome, `L2 ${mode} --isolated 的 HOME 与隔离标记不一致`)
  assert.ok(
    realHome.startsWith(realTmp + path.sep),
    `L2 ${mode} --isolated 的 HOME 必须位于临时目录之下`,
  )

  assert.equal(process.env.npm_config_offline, "true", `L2 ${mode} --isolated 必须启用 npm_config_offline=true`)
  for (const cfgKey of ["npm_config_userconfig", "npm_config_globalconfig"]) {
    const cfgPath = process.env[cfgKey]
    assert.ok(typeof cfgPath === "string" && cfgPath.trim(), `L2 ${mode} --isolated 缺少 ${cfgKey}`)
    const st = fs.statSync(cfgPath)
    assert.equal(st.isFile() && st.size === 0, true, `L2 ${mode} --isolated 的 ${cfgKey} 必须是空配置文件`)
  }

  await verifySandboxNetworkBlocked()
}

function isolatedLaunch(mode) {
  const requireSandbox = mode === "e2e" || mode === "release"
  if (requireSandbox) {
    assert.equal(process.platform, "darwin", "L2 e2e 与 release 发布验收要求在 macOS (darwin) 隔离拒网沙箱运行")
  }
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "twr-v4-home-"))
  const realIsoHome = fs.realpathSync(home)
  const bin = path.dirname(process.execPath)
  try {
    const env = {
      PATH: [bin, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter),
      HOME: realIsoHome,
      USERPROFILE: realIsoHome,
      TWR_TEST_ISOLATION_HOME: realIsoHome,
      TWR_TEST_ISOLATION_SANDBOX: requireSandbox ? "darwin-seatbelt" : "none",
      DSH_HOME: path.join(realIsoHome, "dsh"),
      XDG_CONFIG_HOME: path.join(realIsoHome, "config"),
      XDG_CACHE_HOME: path.join(realIsoHome, "cache"),
      XDG_DATA_HOME: path.join(realIsoHome, "data"),
      TMPDIR: path.dirname(realIsoHome),
      LANG: "C.UTF-8",
      TZ: "UTC",
      DSH_TELEMETRY_DISABLED: "1",
      npm_config_offline: "true",
      npm_config_cache: path.join(realIsoHome, "npm"),
      npm_config_userconfig: path.join(realIsoHome, "npm-user"),
      npm_config_globalconfig: path.join(realIsoHome, "npm-global"),
      npm_config_audit: "false",
      npm_config_fund: "false",
    }
    if (process.env.DSH_TEST_HOST) {
      env.DSH_TEST_HOST = process.env.DSH_TEST_HOST
    }
    fs.writeFileSync(env.npm_config_userconfig, "")
    fs.writeFileSync(env.npm_config_globalconfig, "")

    let cmd = process.execPath
    let argv = [fileURLToPath(import.meta.url), mode, "--isolated"]
    if (requireSandbox) {
      cmd = "/usr/bin/sandbox-exec"
      argv = [
        "-p",
        '(version 1)(allow default)(deny network*)(allow network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))',
        process.execPath,
        ...argv,
      ]
    }
    const res = spawnSync(cmd, argv, {
      cwd: root,
      env,
      stdio: "inherit",
      timeout: 600_000,
      killSignal: "SIGKILL",
    })
    process.exitCode = res.status ?? 1
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

async function executePlan(mode) {
  validateLayout(root)
  const files = select(mode)
  if (files.length === 0) {
    throw new Error(`测试层 ${mode} 当前为空，无法作为通过回执`)
  }
  const needHost = mode === "e2e" || mode === "release"
  if (needHost) {
    await assertIsolationActive(mode)
    assertValidPhysicalHost(process.env.DSH_TEST_HOST)
  }

  const started = performance.now()
  const runId = randomUUID()
  const inputDigest = treeDigestForInventory(root)
  const receiptDir = fs.mkdtempSync(path.join(os.tmpdir(), "twr-pack-receipt-"))

  try {
    const childEnv = { ...process.env }
    delete childEnv.NODE_TEST_CONTEXT
    delete childEnv.TWR_TEST_PACK_RECEIPT
    delete childEnv.TWR_TEST_RUN_ID
    delete childEnv.TWR_TEST_INPUT_DIGEST

    let packProof = null
    let pollutionProof = null
    if (mode === "release") {
      const collected = collectPack(root, childEnv)
      const data = { runId, inputDigest, pack: collected.pack, proof: collected.proof }
      const receiptDigest = digest(data)
      packProof = { ...collected.proof, receiptDigest }
      const receiptPath = path.join(receiptDir, "pack.json")
      fs.writeFileSync(receiptPath, JSON.stringify({ ...data, receiptDigest }), { flag: "wx", mode: 0o400 })
      childEnv.TWR_TEST_RUN_ID = runId
      childEnv.TWR_TEST_INPUT_DIGEST = inputDigest
      childEnv.TWR_TEST_PACK_RECEIPT = receiptPath
      pollutionProof = verifyPollutedPackRejected(root, childEnv)
    }

    const child = spawnSync(
      process.execPath,
      ["--test", `--test-reporter=${path.join(root, "scripts/test-event-reporter.mjs")}`, ...files],
      {
        cwd: root,
        env: childEnv,
        encoding: "utf8",
        timeout: 600_000,
        maxBuffer: 64 * 1024 * 1024,
        killSignal: "SIGKILL",
      },
    )
    const text = child.stdout ?? ""
    const diagnostic = child.stderr ?? ""
    let raw = []
    let parseOk = true
    try {
      raw = text.trim().split("\n").filter(Boolean).map(JSON.parse)
    } catch {
      parseOk = false
    }
    const collected = collectEvents(root, files, raw, child.status)
    const zeroSkipped = collected.counts.skipped === 0 && collected.counts.failed === 0 && collected.counts.todo === 0
    const releasePackOk = mode !== "release" || (packProof?.ok === true && pollutionProof?.rejected === true)
    const ok = parseOk && collected.ok && zeroSkipped && releasePackOk

    const summary = {
      mode,
      files: files.length,
      counts: collected.counts,
      wallMs: Math.ceil(performance.now() - started),
      ok,
      errors: collected.errors,
      ...(mode === "release" && packProof
        ? {
            pack: {
              expected: packProof.expected,
              actual: packProof.actual,
              digest: packProof.digest,
              tgz: packProof.tgz,
              pollutionRejected: pollutionProof?.rejected === true,
            },
          }
        : {}),
    }
    console.log(JSON.stringify(summary))
    if (!ok) {
      if (diagnostic) process.stderr.write(diagnostic.slice(-24_000))
      process.exitCode = 1
    }
  } finally {
    fs.rmSync(receiptDir, { recursive: true, force: true })
  }
}

async function main() {
  const args = process.argv.slice(2)
  const mode = args[0]
  const isolated = args.includes("--isolated")
  assert.ok(mode, "请指定测试模式（unit | e2e | release）")
  select(mode)
  if (!isolated) {
    isolatedLaunch(mode)
    return
  }
  await executePlan(mode)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (err) {
    console.error(err?.message ?? String(err))
    process.exitCode = 1
  }
}
