import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { collectEvents } from "./test-events.mjs"
import { collectPack } from "./test-pack.mjs"
import { select, validateLayout } from "./test-plan.mjs"

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)))

function isolatedLaunch(mode) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "twr-v4-home-"))
  const bin = path.dirname(process.execPath)
  try {
    const env = {
      ...process.env,
      PATH: [bin, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter),
      HOME: home,
      USERPROFILE: home,
      DSH_HOME: path.join(home, "dsh"),
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_CACHE_HOME: path.join(home, "cache"),
      XDG_DATA_HOME: path.join(home, "data"),
      TMPDIR: "/tmp",
      LANG: "C.UTF-8",
      TZ: "UTC",
      DSH_TELEMETRY_DISABLED: "1",
      npm_config_offline: "true",
      npm_config_cache: path.join(home, "npm"),
      npm_config_audit: "false",
      npm_config_fund: "false",
    }
    delete env.NODE_TEST_CONTEXT
    const res = spawnSync(process.execPath, [fileURLToPath(import.meta.url), mode, "--isolated"], {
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

function executePlan(mode) {
  validateLayout(root)
  const files = select(mode)
  if (files.length === 0) {
    throw new Error(`测试层 ${mode} 当前为空，无法作为通过回执`)
  }
  const started = performance.now()
  const child = spawnSync(
    process.execPath,
    ["--test", `--test-reporter=${path.join(root, "scripts/test-event-reporter.mjs")}`, ...files],
    {
      cwd: root,
      env: process.env,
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
  let pack = null
  if (mode === "release") {
    pack = collectPack(root, process.env).proof
  }
  const ok = parseOk && collected.ok && (mode !== "release" || pack?.ok === true)
  const summary = {
    mode,
    files: files.length,
    counts: collected.counts,
    wallMs: Math.ceil(performance.now() - started),
    ok,
    errors: collected.errors,
  }
  console.log(JSON.stringify(summary))
  if (!ok) {
    if (diagnostic) process.stderr.write(diagnostic.slice(-24_000))
    process.exitCode = 1
  }
}

function main() {
  const args = process.argv.slice(2)
  const mode = args[0]
  const isolated = args.includes("--isolated")
  assert.ok(mode, "请指定测试模式（unit | e2e | release）")
  select(mode)
  if (!isolated) {
    isolatedLaunch(mode)
    return
  }
  executePlan(mode)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.error(err?.message ?? String(err))
    process.exitCode = 1
  }
}
