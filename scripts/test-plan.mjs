import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

/**
 * v4 显式测试分层登记清单。
 */
export const layers = Object.freeze({
  unit: Object.freeze([
    "tests/core.test.mjs",
    "tests/hosts-agy.test.mjs",
    "tests/hosts-dsh.test.mjs",
    "tests/hosts-mcp.test.mjs",
    "tests/repository-contract.test.mjs",
    "tests/runtime-concurrency.test.mjs",
    "tests/runtime-dag-leases.test.mjs",
    "tests/runtime-tools-lifecycle.test.mjs",
    "tests/transport-orchestrator.test.mjs",
    "tests/transport-runners.test.mjs",
  ]),
  e2e: Object.freeze([
    "tests/e2e/dsh-plugin-real-host.test.mjs",
    "tests/e2e/pack-and-mcp-install.test.mjs",
  ]),
})

export const productFiles = Object.freeze([...layers.unit, ...layers.e2e].sort())

export function layerOf(file) {
  return Object.keys(layers).find((k) => layers[k].includes(file)) ?? null
}

export function select(mode) {
  if (mode === "product" || mode === "release") return [...productFiles]
  assert.ok(Object.hasOwn(layers, mode), `未知测试模式：${mode}`)
  return [...layers[mode]].sort()
}

export function validateLayout(root) {
  const discover = (relDir) => {
    const abs = path.join(root, relDir)
    if (!fs.existsSync(abs)) return []
    return fs
      .readdirSync(abs)
      .filter((name) => name.endsWith(".test.mjs"))
      .map((name) => `${relDir}/${name}`)
  }
  const all = [...layers.unit, ...layers.e2e]
  assert.equal(new Set(all).size, all.length, "测试文件不可重复归属多个层")
  const onDisk = [...discover("tests"), ...discover("tests/e2e")].sort()
  assert.deepEqual(onDisk, [...all].sort(), "tests/ 下的全部 *.test.mjs 必须显式登记在 test-plan.mjs")
}
