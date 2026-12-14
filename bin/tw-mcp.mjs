#!/usr/bin/env node
// tw-mcp — team-work-runtime v4 标准 Stdio MCP Server 唯一薄入口。
import fs from "node:fs"
import { runStdioServer } from "../hosts/mcp/server.mjs"

let version = "0.0.0"
try {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  if (typeof pkg?.version === "string" && pkg.version.trim()) {
    version = pkg.version.trim()
  }
} catch {}

runStdioServer({ version })
