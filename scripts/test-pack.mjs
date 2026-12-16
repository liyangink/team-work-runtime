// 普通候选只打包一次；污染夹具始终独立执行。发布路径依据库存与 npm 实际清单逐项比对。
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const sha = (value) => createHash("sha256").update(value).digest("hex")
export const digest = (value) => sha(JSON.stringify(value))

const sorted = (rows) => rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

const tarballs = (root) =>
  fs
    .readdirSync(root)
    .filter((n) => n.endsWith(".tgz"))
    .sort()
    .map((n) => [n, sha(fs.readFileSync(path.join(root, n)))])

const EXPECTED_FACTORY_RULES = Object.freeze([
  "rules/common/index.md",
  "rules/roles/architect.md",
  "rules/roles/builder.md",
  "rules/roles/expert.md",
  "rules/roles/reviewer.md",
  "rules/roles/scout.md",
])

const REQUIRED_PACK_FILES = Object.freeze([
  ...EXPECTED_FACTORY_RULES,
  "hosts/dsh/index.mjs",
  "hosts/dsh/client/badge.js",
  "hosts/mcp/server.mjs",
  "bin/tw-mcp.mjs",
  "cordis.patch.yml",
  "hosts/agy/plugin.json",
  "hosts/agy/hooks.json",
  "hosts/agy/mcp_config.json",
  "hosts/agy/sidecars/twr-wakeup/sidecar.json",
  "skills/team-work/SKILL.md",
  "hosts/agy/mcp-adapter.mjs",
  "hosts/agy/install.mjs",
  "hosts/agy/install.sh",
])

export const FORBIDDEN_PACK_PREFIX_RE =
  /^(?:(?:scripts|tests|docs|evals|review|research|\.team-work|runtime-v3|workflow|team-work|policy|dsh|mcp|agy|spec-providers)\/|skills\/(?!team-work\/))/

export function validatePack(root, pack, before = tarballs(root)) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
  const inv = JSON.parse(fs.readFileSync(path.join(root, "docs/file-inventory.json"), "utf8"))
  const expected = [...inv.newImplementation, ...inv.sharedBuild]
    .filter((p) => !p.endsWith("/") && (p === "package.json" || pkg.files.some((x) => (x.endsWith("/") ? p.startsWith(x) : p === x))))
    .sort()

  assert.ok(expected.length > 0, "预期发布文件清单不能为空")
  assert.equal(new Set(expected).size, expected.length, "docs/file-inventory.json 中不得包含重复发布路径")
  assert.equal(pack.version, pkg.version, "pack 版本必须与 package.json 一致")

  const actualPaths = pack.files.map((x) => x.path).sort()
  assert.deepEqual(actualPaths, expected, "实际打包清单必须与 docs/file-inventory.json + package.json.files 精确一致")

  const actualRuleFiles = actualPaths.filter((p) => p.startsWith("rules/"))
  assert.deepEqual(actualRuleFiles, EXPECTED_FACTORY_RULES, "发布包 rules/ 目录必须精确等于 6 份出厂规则")

  for (const requiredFile of REQUIRED_PACK_FILES) {
    assert.ok(actualPaths.includes(requiredFile), `发布清单缺少必需资产：${requiredFile}`)
  }

  for (const f of pack.files) {
    assert.equal(FORBIDDEN_PACK_PREFIX_RE.test(f.path), false, `发布包禁止收录非发布或历史目录文件：${f.path}`)
    assert.equal(f.path.endsWith(".DS_Store") || f.path.endsWith(".tgz"), false, `发布包禁止收录系统或压缩产物：${f.path}`)
  }

  const rows = sorted(
    pack.files.map((x) => {
      const file = path.join(root, x.path)
      const st = fs.lstatSync(file)
      const b = fs.readFileSync(file)
      assert.ok(st.isFile(), `发布资产必须是真实文件而非符号链接：${x.path}`)
      assert.equal(b.length, x.size, `发布资产字节数不一致：${x.path}`)
      return [x.path, x.size, sha(b)]
    }),
  )

  const after = tarballs(root)
  assert.deepEqual(after, before, "dry-run pack 不得创建或修改任何 .tgz 文件")

  return {
    ok: true,
    exitCode: 0,
    expected: expected.length,
    actual: rows.length,
    bytes: rows.reduce((n, r) => n + r[1], 0),
    digest: digest(rows),
    tgz: false,
    preexistingTgz: before.length,
    preexistingTgzDigest: digest(before),
    rows,
    version: pack.version,
  }
}

export function collectPack(root, env = process.env) {
  const before = tarballs(root)
  const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: root,
    env: { ...env, npm_config_offline: "true" },
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 90_000,
  })
  assert.equal(result.status, 0, result.stderr || String(result.error ?? ""))
  const [pack] = JSON.parse(result.stdout)
  return { pack, proof: validatePack(root, pack, before) }
}

function copyPackStagingEntry(src, dest) {
  const st = fs.lstatSync(src)
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true })
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      if (ent.name === "node_modules" || ent.name === ".DS_Store" || ent.name.endsWith(".tgz")) continue
      copyPackStagingEntry(path.join(src, ent.name), path.join(dest, ent.name))
    }
    return
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
}

/**
 * 污染打包反例：在独立临时副本注入未登记文件后执行 dry-run pack，验证 validatePack 必然拒绝。
 */
export function verifyPollutedPackRejected(root, env = process.env) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "twr-polluted-pack-"))
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
    copyPackStagingEntry(path.join(root, "package.json"), path.join(tmpDir, "package.json"))
    fs.mkdirSync(path.join(tmpDir, "docs"), { recursive: true })
    copyPackStagingEntry(path.join(root, "docs/file-inventory.json"), path.join(tmpDir, "docs/file-inventory.json"))
    for (const entry of pkg.files) {
      const cleaned = entry.replace(/\/+$/, "")
      const src = path.join(root, cleaned)
      if (fs.existsSync(src)) {
        copyPackStagingEntry(src, path.join(tmpDir, cleaned))
      }
    }
    // 注入未在 file-inventory.json 登记的泄露文件
    const leakedFile = path.join(tmpDir, "hosts/dsh/leaked-unlisted.mjs")
    fs.mkdirSync(path.dirname(leakedFile), { recursive: true })
    fs.writeFileSync(leakedFile, "export const leaked = true\n", "utf8")

    const res = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
      cwd: tmpDir,
      env: { ...env, npm_config_offline: "true" },
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 90_000,
    })
    assert.equal(res.status, 0, res.stderr || String(res.error ?? ""))
    const [pollutedPack] = JSON.parse(res.stdout)
    assert.ok(
      pollutedPack.files.some((f) => f.path === "hosts/dsh/leaked-unlisted.mjs"),
      "污染样本未如期进入 dry-run 输出，测试前提无效",
    )
    assert.throws(
      () => validatePack(tmpDir, pollutedPack, []),
      /实际打包清单必须与/,
      "包含未登记污染文件的包必须被发布校验拒绝",
    )
    return { ok: true, rejected: true }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

export function packForTest(root, env = process.env) {
  const { TWR_TEST_RUN_ID: runId, TWR_TEST_INPUT_DIGEST: inputDigest, TWR_TEST_PACK_RECEIPT: file } = process.env
  if (!runId && !inputDigest && !file) {
    return collectPack(root, env).pack
  }
  assert.ok(runId && inputDigest && file, "正式验收上下文缺失本轮普通 pack 回执")
  const envelope = JSON.parse(fs.readFileSync(file, "utf8"))
  assert.equal(envelope.runId, runId)
  assert.equal(envelope.inputDigest, inputDigest)
  assert.equal(envelope.receiptDigest, digest({ runId, inputDigest, pack: envelope.pack, proof: envelope.proof }))
  assert.deepEqual(validatePack(root, envelope.pack), envelope.proof)
  return envelope.pack
}
