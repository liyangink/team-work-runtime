import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// DSH 绑定：调用配置快照解析、dispatch-plan、models、init 与模型快照。
import assert from "node:assert/strict"
import { writeFile, readFile, access, mkdir, cp, mkdtemp, symlink, chmod, readdir, realpath, rm } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import fsPromises from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test, { mock } from "node:test"

import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { loadTask } from "../../runtime-v3/store.mjs"
import { resolveTiers, validateTierSettings, TIERS } from "../../runtime-v3/dsh-map.mjs"
import { FIX_WORKFLOW, FIX_POLICY, makeProject, autoCaller, caller, openTask, asLegacyTask, seedConvergedStage } from "./v3-fixtures.mjs"

const BASE_CONFIG = {
  entryId: "team-work-dsh", profile: "fixture-profile", tiers: {
    junior: { provider: "vendor-junior", model: "model-junior" },
    senior: { provider: "vendor-senior", model: "model-senior" },
    expert: { provider: "vendor-expert", model: "model-expert" },
  },
}
process.env.TW_DSH_CONFIG = JSON.stringify(BASE_CONFIG)

async function setConfig(config) { process.env.TW_DSH_CONFIG = JSON.stringify(config) }

async function hasFile(file) {
  return access(file).then(() => true, () => false)
}

async function withEnvironment(values, action) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  try {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    return await action()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

export { BASE_CONFIG, FIX_POLICY, FIX_WORKFLOW, TIERS, access, asLegacyTask, assert, autoCaller, caller, cardView, chmod, cp, decisionView, fsPromises, hasFile, loadTask, makeProject, mkdir, mkdtemp, mock, openTask, path, pathToFileURL, readFile, readdir, realpath, resolveTiers, rm, roleModel, seedConvergedStage, setConfig, symlink, test, tmpdir, tw, validateTierSettings, withEnvironment, writeFile }
