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

let host = null
const args = process.argv.slice(2)
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg !== "--host" && !arg.startsWith("--host=")) continue
  const value = arg === "--host" ? args[++i] : arg.slice("--host=".length)
  if (!value?.trim() || (arg === "--host" && value.startsWith("-"))) {
    process.stderr.write("tw-mcp: --host 缺少宿主名（支持 agy）\n")
    process.exit(1)
  }
  if (value !== "agy") {
    process.stderr.write(`tw-mcp: 未知宿主 ${JSON.stringify(value)}（支持 agy）\n`)
    process.exit(1)
  }
  host = value
}

if (host === "agy") {
  const { createAgyMcpAdapter } = await import("../hosts/agy/mcp-adapter.mjs")
  runStdioServer({ version, hostAdapter: createAgyMcpAdapter() })
} else {
  runStdioServer({ version })
}
