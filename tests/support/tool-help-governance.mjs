import { cardView,decisionView,roleModel,fixtureTw,rawPublicTw } from "./v3-fixtures.mjs"
// 批准稿 §9.3 的组合门禁。分组的状态例复用已交付的真实入口回归，
// 本文件补跨组一致性、原始字节、实际选边与发布资源检查；不再复制一套业务夹具。
import test, { before, after } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createRequire } from "node:module"
import { promisify } from "node:util"
import { tw, KNOWN_COMMANDS } from "../../runtime-v3/cli.mjs"
import { COMMAND_SPECS, GLOBAL_SPECS, HELP_TOPICS, REASON_TAGS, NATIVE_PARAMETER_KEYS, SHARED_KEYS, DISPATCH_NOTICE_KEYS , parseWritableEntry } from "../../runtime-v3/help/contract.mjs"
import { parseCommand, classifyHelpQuery, isStrictReadOnlyHelpArgs } from "../../runtime-v3/help/parse.mjs"
import { getHelp } from "../../runtime-v3/help/index.mjs"
import { HELP_GROUPS, COMMAND_GROUPS, loadHelpGroup } from "../../runtime-v3/help/content.mjs"
import { renderFailure } from "../../runtime-v3/help/errors.mjs"
import { renderMemberActionHint } from "../../runtime-v3/help/member-hints.mjs"
import { normalizeModelRef } from "../../runtime-v3/dsh-map.mjs"
import { initTask } from "../../runtime-v3/store.mjs"
import { systemPromptSection } from "../../dsh/settings.js"
import { twToolDefinition } from "../../dsh/tw-tool.js"
import { twDispatchDefinition } from "../../dsh/tw-dispatch.js"

const repo = path.resolve(fileURLToPath(new URL("../../", import.meta.url)))
const read = (file) => readFile(path.join(repo, file), "utf8")
const exec = promisify(execFile)
const json = JSON.stringify
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex")
const size = (text) => Buffer.byteLength(text, "utf8")
const keys = (object) => Object.keys(object).sort()
const name = "demo-task"
const config = { entryId: "team-work-dsh", profile: "fixture-profile", tiers: Object.fromEntries(
  ["junior", "senior", "expert"].map(tier => [tier, { provider: "sample-provider", model: "sample-" + tier }])
) }
const groups = () => Object.fromEntries(HELP_GROUPS.map(group => {
  const loaded = loadHelpGroup(group)
  assert.equal(loaded.complete, true, group + "：" + json(loaded.diagnostics))
  assert.deepEqual(loaded.diagnostics, [])
  return [group, loaded.data]
}))
const good = (result) => { assert.equal(result.ok, true, json(result)); return result }
const refused = (result, code) => { assert.equal(result.ok, false, json(result)); assert.equal(result.code, code, json(result)); assert.ok(result.fix, code); return result }
const taskArgs = (cmd, ...args) => [cmd, "--task", name, ...args]
let home
const envKeys = ["HOME", "USERPROFILE", "TW_DSH_CONFIG", "TW_PROJECT_ROOT", "TW_CMD"]
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
before(async () => {
  home = await mkdtemp(path.join(tmpdir(), "twr-governance-home-"))
  Object.assign(process.env, { HOME: home, USERPROFILE: home, TW_DSH_CONFIG: json(config), TW_CMD: "tw" })
  delete process.env.TW_PROJECT_ROOT
})
after(async () => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
  if (home) await rm(home, { recursive: true, force: true })
})
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "twr-governance-"))
  const projectRoot = path.join(root, "project"), userRulesRoot = path.join(root, "user-rules")
  await mkdir(projectRoot)
  t.after(() => rm(root, { recursive: true, force: true }))
  const opts = { projectRoot, userRulesRoot }
  const call=args=>fixtureTw(args,opts)
  const put = async (relative, body) => {
    const file = path.join(projectRoot, relative)
    await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, body)
  }
  return { root, projectRoot, userRulesRoot, opts, call, put, task: (cmd, ...args) => call(taskArgs(cmd, ...args)) }
}
// 目录存在性、符号链接目标和文件原始字节都参与比较；只遍历本测试生成的根。
async function tree(root, rel = "") {
  const out = []
  for (const item of (await readdir(path.join(root, rel), { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
    const name = path.join(rel, item.name), file = path.join(root, name)
    if (item.isDirectory()) out.push([name + "/"], ...await tree(root, name))
    else if (item.isSymbolicLink()) out.push([name, "link", await readlink(file)])
    else out.push([name, sha(await readFile(file))])
  }
  return out
}
const helpQueries = () => [["help"], ["-h"], ["--help"], ...Object.keys(COMMAND_SPECS).flatMap(cmd => [["help", cmd], [cmd, "--help"], [cmd, "-h"]]), ...Object.keys(HELP_TOPICS).map(topic => ["help", ...topic.split(" ")])]



// fix 文案中的具体 JSON 例须能原样解析；{quote,fields} 等类型简写不是 JSON 示例。
function assertInlineExamples(text, label) {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (!['{"', '["', '[{'].includes(text.slice(i, i + 2))) continue
    const start = i, stack = []
    let quoted = false, escaped = false, closed = false
    for (; i < text.length; i++) {
      const ch = text[i]
      if (quoted) {
        if (escaped) escaped = false
        else if (ch === "\\") escaped = true
        else if (ch === '"') quoted = false
      } else if (ch === '"') quoted = true
      else if (ch === "{" || ch === "[") stack.push(ch)
      else if (ch === "}" || ch === "]") {
        assert.equal(stack.pop(), ch === "}" ? "{" : "[", label)
        if (!stack.length) { closed = true; break }
      }
    }
    assert.ok(closed, label + " 内联示例未闭合")
    assert.doesNotThrow(() => JSON.parse(text.slice(start, i + 1)), label)
    count++
  }
  return count
}

export { COMMAND_GROUPS, COMMAND_SPECS, DISPATCH_NOTICE_KEYS, GLOBAL_SPECS, HELP_GROUPS, HELP_TOPICS, KNOWN_COMMANDS, NATIVE_PARAMETER_KEYS, REASON_TAGS, SHARED_KEYS, access, after, assert, assertInlineExamples, before, cardView, chmod, classifyHelpQuery, config, copyFile, createHash, createRequire, decisionView, envKeys, exec, execFile, fileURLToPath, fixture, fixtureTw, getHelp, good, groups, helpQueries, home, initTask, isStrictReadOnlyHelpArgs, json, keys, loadHelpGroup, mkdir, mkdtemp, name, normalizeModelRef, originalEnv, parseCommand, parseWritableEntry, path, pathToFileURL, promisify, rawPublicTw, read, readFile, readFileSync, readdir, readlink, realpath, refused, renderFailure, renderMemberActionHint, repo, rm, roleModel, sha, size, systemPromptSection, taskArgs, test, tmpdir, tree, tw, twDispatchDefinition, twToolDefinition, writeFile }
