import fsp from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { computeRosterCoverageAlert } from "../../runtime/board.mjs"

export const CONFIG_APP_URI = "ui://twr/config.html"
export const CONFIG_APP_MIME = "text/html;profile=mcp-app"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_HTML_PATH = path.join(__dirname, "ui", "config.html")

/**
 * MCP App 配置页严格合并为 2 个工具：tw-config-open + tw-app-config(action: "get"|"save")。
 */
export function getAppToolDefinitions() {
  const openTool = {
    name: "tw-config-open",
    title: "TWR 工位配置",
    description:
      "打开 Team-Work Runtime v4 全局配置中心（管理 AGY 运行参数与 6 工位 stations 花名册，只读对照 DSH stations 并检视覆盖告警）。",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: true,
    },
    _meta: {
      ui: { resourceUri: CONFIG_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [{ type: "global", title: "TWR 配置" }],
      },
    },
  }

  const appConfigTool = {
    name: "tw-app-config",
    title: "读写 TWR 全局配置",
    description:
      "MCP App 配置页专用内部接口：action=\"get\" 读取 AGY stations、在线模型目录与只读 DSH stations；action=\"save\" 校验并原子落盘 AGY stations 与运行参数。",
    inputSchema: {
      type: "object",
      required: ["action"],
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["get", "save"], description: "操作类型：get 或 save" },
        refreshAgy: { type: "boolean", description: "action=\"get\" 时是否强制刷新 AGY 在线模型列表" },
        config: { type: "object", description: "action=\"save\" 时提交的完整配置对象" },
        forceOverwrite: { type: "boolean", description: "当原配置损坏时显式确认强制覆盖" },
      },
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  }

  return Object.freeze([openTool, appConfigTool])
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function createAppUiHandlers({
  configStore,
  orchestrator = null,
  sidecarClient = null,
  dshRunner = null,
  env = process.env,
} = {}) {
  if (!configStore) throw new Error("createAppUiHandlers 需要有效的 configStore")

  function isWriteDisabled() {
    return env?.TWR_DISABLE_APP_WRITE_TOOLS === "1"
  }

  function listResources() {
    return [
      {
        uri: CONFIG_APP_URI,
        name: "TWR v4 工位配置中心",
        description: "Team-Work Runtime v4 AGY 全局工位花名册与运行时配置界面",
        mimeType: CONFIG_APP_MIME,
        _meta: { ui: { prefersBorder: false } },
      },
    ]
  }

  async function readResource(uri) {
    if (uri !== CONFIG_APP_URI) {
      const err = new Error(`未知的资源 URI：${uri}`)
      err.code = -32002
      throw err
    }
    const htmlPath = env?.TWR_APP_HTML_PATH?.trim() || DEFAULT_HTML_PATH
    const html = await fsp.readFile(htmlPath, "utf8")
    return {
      contents: [
        {
          uri: CONFIG_APP_URI,
          mimeType: CONFIG_APP_MIME,
          text: html,
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }
  }

  async function buildState({ refreshAgy = false } = {}) {
    const storeState = configStore.getState()
    let roster = null
    let rosterCorruptErr = null
    if (orchestrator && typeof orchestrator.readRoster === "function") {
      try {
        roster = await orchestrator.readRoster({ forceRefresh: Boolean(refreshAgy) })
      } catch (err) {
        if (err?.code === "AGY_CONFIG_CORRUPT" || storeState.corrupt) {
          rosterCorruptErr = err
        } else {
          roster = { error: String(err?.message ?? err) }
        }
      }
    }

    // 当 agy-stations.json 损坏导致 readRoster() 中断时，仍单独降级查询 AGY 在线模型与 DSH 只读状态以支持 UI 覆盖修复
    let fallbackDsh = null
    let fallbackAgyModels = null
    let fallbackAgyConnected = false
    let fallbackAgyWarning = null
    if (rosterCorruptErr || !roster) {
      if (dshRunner && typeof dshRunner.readStations === "function") {
        try {
          fallbackDsh = await dshRunner.readStations({ forceRefresh: Boolean(refreshAgy) })
        } catch (err) {
          fallbackDsh = { connected: false, stations: {}, warning: String(err?.message ?? err) }
        }
      }
      if (sidecarClient && typeof sidecarClient.request === "function") {
        try {
          const listRes = await sidecarClient.request("agy/list_models", { force: Boolean(refreshAgy) })
          fallbackAgyConnected = true
          fallbackAgyModels = (Array.isArray(listRes?.models) ? listRes.models : [])
            .map((m) => {
              const id = typeof m === "string" ? m.trim() : String(m?.model ?? m?.id ?? "").trim()
              if (!id) return null
              return { id, model: id, family: m?.family || "unknown" }
            })
            .filter(Boolean)
        } catch (err) {
          fallbackAgyConnected = false
          fallbackAgyWarning = String(err?.message ?? err)
        }
      }
    }

    const runnersMap = roster?.runners ?? {}
    const dshRunnerEntry =
      runnersMap["dsh-acp"] ??
      Object.values(runnersMap).find((r) => r && r.platform === "dsh") ??
      null
    const agyRunnerEntry =
      runnersMap["agy-conv"] ??
      Object.values(runnersMap).find((r) => r && r.platform === "agy") ??
      null

    const dshStations = {}
    for (const [stationKey, entries] of Object.entries(roster?.stations ?? fallbackDsh?.stations ?? {})) {
      const nonAgy = (Array.isArray(entries) ? entries : []).filter((e) => e && e.provider !== "agy")
      if (nonAgy.length > 0) dshStations[stationKey] = nonAgy
    }

    const dshSummary = fallbackDsh
      ? {
          connected: fallbackDsh.connected !== false,
          ...(fallbackDsh.profile ? { profile: fallbackDsh.profile } : {}),
          stations: dshStations,
          ...(fallbackDsh.warning ? { warning: fallbackDsh.warning } : {}),
        }
      : dshRunnerEntry
        ? {
            connected: dshRunnerEntry.connected !== false,
            ...(dshRunnerEntry.profile ? { profile: dshRunnerEntry.profile } : {}),
            stations: dshStations,
            ...(dshRunnerEntry.warning ? { warning: dshRunnerEntry.warning } : {}),
          }
        : {
            connected: false,
            stations: {},
            warning: roster?.error || "DSH ACP 未连接",
          }

    const agyModels = fallbackAgyModels
      ? fallbackAgyModels
      : (Array.isArray(roster?.models) ? roster.models : [])
          .filter((m) => m && m.provider === "agy" && typeof m.model === "string")
          .map((m) => ({
            id: m.model,
            model: m.model,
            family: m.family,
          }))

    const agySummary = {
      connected: fallbackAgyModels ? fallbackAgyConnected : (agyRunnerEntry ? agyRunnerEntry.connected !== false : false),
      models: agyModels,
      stations: storeState.config.stations,
      ...(fallbackAgyWarning ? { warning: fallbackAgyWarning } : {}),
      ...(agyRunnerEntry?.warning ? { warning: agyRunnerEntry.warning } : {}),
      ...(!fallbackAgyModels && !agyRunnerEntry && roster?.error ? { warning: roster.error } : {}),
    }

    const coverageAlert = roster && !roster.error ? computeRosterCoverageAlert(roster) : null

    return {
      ok: true,
      readOnlyMode: isWriteDisabled() || configStore.readOnly === true,
      exists: storeState.exists,
      corrupt: storeState.corrupt,
      configPath: storeState.configPath,
      runtimeSettingsPath: storeState.runtimeSettingsPath,
      updatedAt: storeState.updatedAt,
      config: storeState.config,
      effectiveRuntime: storeState.effectiveRuntime,
      agy: agySummary,
      dsh: dshSummary,
      mergedStations: roster?.stations ?? {},
      coverageAlert,
      ...(Array.isArray(roster?.warnings) && roster.warnings.length > 0 ? { rosterWarnings: roster.warnings } : {}),
    }
  }

  async function openConfig() {
    return buildState({ refreshAgy: false })
  }

  async function handleAppConfig(args = {}) {
    const action = args?.action
    if (action === "get") {
      return buildState({ refreshAgy: Boolean(args?.refreshAgy) })
    }
    if (action === "save") {
      if (isWriteDisabled()) {
        return {
          ok: false,
          code: "APP_WRITE_DISABLED",
          message: "当前处于只读降级模式（TWR_DISABLE_APP_WRITE_TOOLS=1），禁止通过 MCP 工具保存配置" +
            (configStore.configPath ? `；请手动编辑 ${configStore.configPath}` : ""),
        }
      }
      if (configStore.readOnly === true) {
        return { ok: false, code: "HOST_CONFIG_UNSUPPORTED", message: "当前宿主模式不支持保存配置" }
      }
      if (!isPlainObject(args?.config)) {
        return {
          ok: false,
          code: "INVALID_PARAMS",
          message: "tw-app-config action=\"save\" 必须传入合法的 config 对象",
        }
      }
      if (args.forceOverwrite !== undefined && typeof args.forceOverwrite !== "boolean") {
        return {
          ok: false,
          code: "INVALID_PARAMS",
          message: `tw-app-config forceOverwrite 必须是布尔值，收到：${typeof args.forceOverwrite}`,
        }
      }
      const forceOverwrite = args.forceOverwrite === true
      const saved = await configStore.save(args.config, { forceOverwrite })
      const latestState = await buildState({ refreshAgy: false })
      return {
        ...latestState,
        saved: true,
        warnings: saved.warnings,
      }
    }
    return {
      ok: false,
      code: "INVALID_PARAMS",
      message: `tw-app-config action 必须为 "get" 或 "save"，收到：${String(action)}`,
    }
  }

  return {
    listResources,
    readResource,
    openConfig,
    handleAppConfig,
    isWriteDisabled,
  }
}
