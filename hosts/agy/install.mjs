import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const scriptPath = fileURLToPath(import.meta.url)
const skillMarkerName = ".twr-managed-skill.json"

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
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx" })
  try {
    fs.renameSync(tmpPath, destPath)
  } catch (err) {
    fs.rmSync(tmpPath, { force: true })
    throw err
  }
}

function isManagedSkill(dest, marker) {
  const markerPath = path.join(dest, skillMarkerName)
  if (!fs.lstatSync(markerPath, { throwIfNoEntry: false })?.isFile()) return false
  if (!fs.readdirSync(dest).includes(skillMarkerName)) return false
  try {
    const parsed = JSON.parse(fs.readFileSync(markerPath, "utf8"))
    const entries = Object.entries(marker)
    return isPlainObject(parsed) && Object.keys(parsed).length === entries.length &&
      entries.every(([key, value]) => parsed[key] === value)
  } catch {
    return false
  }
}

function readSkillSourceEntries(source, isRoot) {
  const entries = fs.readdirSync(source, { withFileTypes: true })
  for (const entry of entries) {
    if ((isRoot && entry.name.toLowerCase() === skillMarkerName) || !(entry.isDirectory() || entry.isFile())) {
      throw new Error(`技能源含保留名称或非普通文件/目录：${path.join(source, entry.name)}`)
    }
  }
  return entries
}

// 在改写安装目标前校验源父目录和整棵技能树，防止遇到非法源条目时只更新了一部分。
function validateSkillSourceTree(source, isRoot = false) {
  const parent = path.dirname(source)
  if (isRoot && !fs.lstatSync(parent).isDirectory()) throw new Error(`技能源父目录必须是实体目录：${parent}`)
  if (!fs.lstatSync(source).isDirectory()) throw new Error(`技能源必须是实体目录：${source}`)
  for (const entry of readSkillSourceEntries(source, isRoot)) {
    if (entry.isDirectory()) validateSkillSourceTree(path.join(source, entry.name))
  }
}

// 只复制实体目录和普通文件；目标中的软链只移除、不跟随，保证技能文件不逃出 skills/。
function syncSkillTree(source, dest, isRoot = false) {
  const sourceEntries = readSkillSourceEntries(source, isRoot)
  const keep = new Set(sourceEntries.map((entry) => entry.name))
  if (isRoot) keep.add(skillMarkerName)
  // 先清理过期名称，避免大小写不敏感的文件系统把同名新文件一并清理掉。
  for (const name of fs.readdirSync(dest)) {
    if (!keep.has(name)) fs.rmSync(path.join(dest, name), { recursive: true })
  }
  for (const entry of sourceEntries) {
    const from = path.join(source, entry.name)
    const to = path.join(dest, entry.name)
    const current = fs.lstatSync(to, { throwIfNoEntry: false })
    const sameType = entry.isDirectory() ? current?.isDirectory() : current?.isFile()
    if (current && !sameType) fs.rmSync(to, { recursive: true })
    if (entry.isDirectory()) {
      if (!sameType) fs.mkdirSync(to)
      syncSkillTree(from, to)
    } else {
      const content = fs.readFileSync(from)
      if (!sameType || !content.equals(fs.readFileSync(to))) writeFileAtomicSync(to, content)
    }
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

/** 拼装 AGY 插件：四处受管软链、两处受管技能实体拷贝及自包含 mcp_config.json。 */
export function installAgyPlugin({ targetDir, env = process.env, nodePath = process.execPath } = {}) {
  const resolvedNode = typeof nodePath === "string" ? nodePath.trim() : ""
  if (!resolvedNode) {
    throw new Error("nodePath 不能为空")
  }
  const agyDir = fs.realpathSync(path.dirname(scriptPath))
  const pkgRoot = fs.realpathSync(path.resolve(agyDir, "../.."))
  const binEntry = fs.realpathSync(path.join(pkgRoot, "bin/tw-mcp.mjs"))
  const target = path.resolve(targetDir ?? path.join(env.HOME || os.homedir(), ".gemini/config/plugins/team-work-runtime"))
  const mounts = ["plugin.json", "hooks.json", "hooks", "sidecars"]
    .map((name) => [name, fs.realpathSync(path.join(agyDir, name))])
  const skillCopies = [
    ["skills/team-work", path.join(pkgRoot, "skills/team-work")],
    ["skills/agent-dispatch", path.join(agyDir, "skills/agent-dispatch")],
  ]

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
    return [dest, source, targetStat?.isDirectory() ? inspect(dest, false) : undefined]
  })
  const copies = skillCopies.map(([name, source]) => {
    validateSkillSourceTree(source, true)
    const dest = path.join(target, name)
    const marker = { managedBy: "team-work-runtime", version: 1, skill: path.basename(name) }
    const st = skillsStat?.isDirectory() ? fs.lstatSync(dest, { throwIfNoEntry: false }) : undefined
    if (st && !st.isSymbolicLink() && !(st.isDirectory() && isManagedSkill(dest, marker))) {
      throw new Error(`拒绝覆盖非软链受管位：${dest}`)
    }
    return { dest, source, marker, st }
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
  for (const { dest, source, marker, st } of copies) {
    if (st?.isSymbolicLink()) fs.unlinkSync(dest)
    if (!st?.isDirectory()) {
      fs.mkdirSync(dest)
      // 先登记所有权；复制中途失败时可重试，不需要人工清理半成品。
      writeFileAtomicSync(path.join(dest, skillMarkerName), `${JSON.stringify(marker)}\n`)
    }
    syncSkillTree(source, dest, true)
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
    skillCopies,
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
      const { target, pkgRoot, mounts, skillCopies, mcpConfig } = installAgyPlugin({ targetDir, nodePath })
      const lines = [
        `AGY 插件已挂载到：${target}`,
        `运行时目录：${pkgRoot}`,
        ...mounts.map(([name, source]) => `  - ${name} -> ${source}`),
        ...skillCopies.map(([name, source]) => `  - ${name}（实体拷贝，源：${source}）`),
        `  - mcp_config.json -> ${mcpConfig.command} ${mcpConfig.args.join(" ")}`,
        `共配置 ${mounts.length} 处受管软链、${skillCopies.length} 处受管技能实体拷贝与 1 份 mcp_config.json。请重启 AGY 使插件变更生效。`,
      ]
      process.stdout.write(`${lines.join("\n")}\n`)
    }
  } catch (err) {
    process.stderr.write(`AGY 插件安装失败：${err.message}\n`)
    process.exitCode = 1
  }
}
