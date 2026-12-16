import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const scriptPath = fileURLToPath(import.meta.url)

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function isManagedMcpConfig(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"))
    if (!isPlainObject(parsed)) return false
    const topKeys = Object.keys(parsed)
    if (topKeys.length !== 1 || topKeys[0] !== "mcpServers") return false
    if (!isPlainObject(parsed.mcpServers)) return false
    const serverKeys = Object.keys(parsed.mcpServers)
    if (serverKeys.length !== 1 || serverKeys[0] !== "team-work-runtime") return false
    const entry = parsed.mcpServers["team-work-runtime"]
    return isPlainObject(entry) && typeof entry.command === "string" && entry.command.trim().length > 0
  } catch {
    return false
  }
}

function writeFileAtomicSync(destPath, content) {
  const tmpPath = path.join(
    path.dirname(destPath),
    `.${path.basename(destPath)}.tmp-${process.pid}-${Date.now()}`,
  )
  fs.writeFileSync(tmpPath, content, "utf8")
  try {
    fs.renameSync(tmpPath, destPath)
  } catch (err) {
    fs.rmSync(tmpPath, { force: true })
    throw err
  }
}

function parseCliArgs(args) {
  let targetDir
  let nodePath
  let help = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "-h" || arg === "--help") {
      help = true
      continue
    }
    if (arg === "--target") {
      const value = args[i + 1]
      if (!value || value.startsWith("-")) {
        throw new Error("用法：node install.mjs [--target <dir> | --target=<dir>] [--node <path> | --node=<path>]")
      }
      targetDir = value
      i += 1
      continue
    }
    if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length)
      if (!value.trim()) {
        throw new Error("用法：node install.mjs [--target <dir> | --target=<dir>] [--node <path> | --node=<path>]")
      }
      targetDir = value
      continue
    }
    if (arg === "--node") {
      const value = args[i + 1]
      if (!value || value.startsWith("-")) {
        throw new Error("用法：node install.mjs [--target <dir> | --target=<dir>] [--node <path> | --node=<path>]")
      }
      nodePath = value
      i += 1
      continue
    }
    if (arg.startsWith("--node=")) {
      const value = arg.slice("--node=".length)
      if (!value.trim()) {
        throw new Error("用法：node install.mjs [--target <dir> | --target=<dir>] [--node <path> | --node=<path>]")
      }
      nodePath = value
      continue
    }
    throw new Error("用法：node install.mjs [--target <dir> | --target=<dir>] [--node <path> | --node=<path>]")
  }
  return { help, targetDir, nodePath }
}

/** 用当前包的真实路径拼装 AGY 插件，维护两个容器、六处受管软链与自包含 mcp_config.json。 */
export function installAgyPlugin({ targetDir, env = process.env, nodePath = process.execPath } = {}) {
  const resolvedNode = typeof nodePath === "string" ? nodePath.trim() : ""
  if (!resolvedNode) {
    throw new Error("nodePath 不能为空")
  }
  const agyDir = fs.realpathSync(path.dirname(scriptPath))
  const pkgRoot = fs.realpathSync(path.resolve(agyDir, "../.."))
  const binEntry = fs.realpathSync(path.join(pkgRoot, "bin/tw-mcp.mjs"))
  const target = path.resolve(targetDir ?? path.join(env.HOME || os.homedir(), ".gemini/config/plugins/team-work-runtime"))
  const mounts = [
    ...["plugin.json", "hooks.json", "hooks", "sidecars"].map((name) => [name, path.join(agyDir, name)]),
    ["skills/team-work", path.join(pkgRoot, "skills/team-work")],
    ["skills/agent-dispatch", path.join(agyDir, "skills/agent-dispatch")],
  ].map(([name, source]) => [name, fs.realpathSync(source)])

  function inspect(dest, container) {
    const st = fs.lstatSync(dest, { throwIfNoEntry: false })
    if (st && !st.isSymbolicLink() && !(container && st.isDirectory())) {
      throw new Error(`拒绝覆盖非软链${container ? "容器" : "受管位"}：${dest}`)
    }
    return st
  }

  // 先检查冲突；容器若是软链，不沿旧目标检查或修改任何子路径。
  const skills = path.join(target, "skills")
  const targetStat = inspect(target, true)
  const skillsStat = targetStat?.isDirectory() ? inspect(skills, true) : undefined
  const links = mounts.map(([name, source]) => {
    const dest = path.join(target, name)
    const parent = name.startsWith("skills/") ? skillsStat : targetStat
    return [dest, source, parent?.isDirectory() ? inspect(dest, false) : undefined]
  })

  const mcpDest = path.join(target, "mcp_config.json")
  const mcpStat = targetStat?.isDirectory() ? fs.lstatSync(mcpDest, { throwIfNoEntry: false }) : undefined
  if (mcpStat && !mcpStat.isSymbolicLink() && !(mcpStat.isFile() && isManagedMcpConfig(mcpDest))) {
    throw new Error(`拒绝覆盖非软链受管位：${mcpDest}`)
  }

  for (const [dir, st] of [[target, targetStat], [skills, skillsStat]]) {
    if (st?.isSymbolicLink()) fs.unlinkSync(dir)
    if (!st?.isDirectory()) fs.mkdirSync(dir, { recursive: true })
  }
  for (const [dest, source, st] of links) {
    if (st?.isSymbolicLink()) fs.unlinkSync(dest)
    fs.symlinkSync(source, dest)
  }

  if (mcpStat?.isSymbolicLink()) fs.unlinkSync(mcpDest)
  const mcpArgs = [binEntry, "--host", "agy"]
  const mcpPayload = {
    mcpServers: {
      "team-work-runtime": {
        command: resolvedNode,
        args: mcpArgs,
      },
    },
  }
  writeFileAtomicSync(mcpDest, `${JSON.stringify(mcpPayload, null, 2)}\n`)

  return {
    target,
    pkgRoot,
    mounts,
    mcpConfig: {
      path: mcpDest,
      command: resolvedNode,
      args: mcpArgs,
    },
  }
}

const entry = process.argv[1]
if (entry && fs.lstatSync(entry, { throwIfNoEntry: false }) && fs.realpathSync(entry) === fs.realpathSync(scriptPath)) {
  try {
    const { help, targetDir, nodePath } = parseCliArgs(process.argv.slice(2))
    if (help) {
      process.stdout.write(
        "用法：node install.mjs [--target <dir> | --target=<dir>] [--node <path> | --node=<path>]\n",
      )
    } else {
      const { target, pkgRoot, mounts, mcpConfig } = installAgyPlugin({ targetDir, nodePath })
      const lines = [
        `AGY 插件已挂载到：${target}`,
        `运行时目录：${pkgRoot}`,
        ...mounts.map(([name, source]) => `  - ${name} -> ${source}`),
        `  - mcp_config.json -> ${mcpConfig.command} ${mcpConfig.args.join(" ")}`,
        `共配置 ${mounts.length} 项软链与 1 份 mcp_config.json。请重启 AGY 使插件变更生效。`,
      ]
      process.stdout.write(`${lines.join("\n")}\n`)
    }
  } catch (err) {
    process.stderr.write(`AGY 插件安装失败：${err.message}\n`)
    process.exitCode = 1
  }
}
