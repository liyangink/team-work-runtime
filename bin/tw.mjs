#!/usr/bin/env node
// tw — team-work v3 CLI 入口；全局根在实际选项位解析，与业务共享同一规范结果。
import fs from "node:fs"
import { executeParsedCommand } from "../runtime-v3/cli.mjs"
import { parseCommand } from "../runtime-v3/help/parse.mjs"
import { project,renderTerminal } from "../runtime-v3/shell/public-view.mjs"
import { renderFailure } from "../runtime-v3/help/errors.mjs"

const argv = process.argv.slice(2)
if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v")) {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  process.stdout.write(String(pkg.version ?? "0.0.0") + "\n")
  process.exitCode = 0
} else {
  const parsed = parseCommand(argv)
  const projectRoot = parsed.global["project-root"] ?? process.env.TW_PROJECT_ROOT ?? process.cwd()
  try {
    const card = await executeParsedCommand(parsed, { projectRoot })
    process.stdout.write(renderTerminal(card) + "\n")
    process.exitCode = card?.ok === false ? 1 : 0
  } catch (error) {
    process.stderr.write(renderTerminal(project(renderFailure({ command: parsed.command, code: error.code ?? "RUNTIME_ERROR", message: error.message }),{command:parsed.command})) + "\n")
    process.exitCode = 1
  }
}
