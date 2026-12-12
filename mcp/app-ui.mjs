import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CONFIG_APP_URI = "ui://twr/config.html";
export const CONFIG_APP_MIME = "text/html;profile=mcp-app";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HTML_PATH = path.join(__dirname, "ui", "config.html");

export function getAppToolDefinitions({ disableWrite = false } = {}) {
  const openTool = {
    name: "tw-config-open",
    title: "TWR 配置",
    description: "打开 Team-Work Runtime 全局配置中心（管理 AGY 运行参数与 AGY 三档模型池，并只读对照 DSH tiers）。",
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
  };

  const getStateTool = {
    name: "tw-app-get-state",
    title: "读取 TWR 配置状态",
    description: "MCP App 配置页专用内部接口：读取当前 AGY 配置、实时 AGY 模型池（可选 refreshAgy=true 强制刷新）及只读 DSH tiers。",
    inputSchema: {
      type: "object",
      properties: {
        refreshAgy: { type: "boolean", description: "是否强制刷新 AGY 在线模型列表" },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  };

  const saveConfigTool = {
    name: "tw-app-save-config",
    title: "保存 TWR 配置",
    description: "MCP App 配置页专用内部接口：校验并原子保存 AGY 运行配置与模型池。",
    inputSchema: {
      type: "object",
      properties: {
        config: { type: "object", description: "完整配置对象" },
        forceOverwrite: { type: "boolean", description: "当原文件损坏时显式确认覆盖" },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  };

  return Object.freeze(
    disableWrite
      ? [openTool, getStateTool]
      : [openTool, getStateTool, saveConfigTool],
  );
}

/**
 * 构建 MCP App 资源读取与配置工具处理器。
 */
export function createAppUiHandlers({
  configStore,
  executionEngine,
  env = process.env,
} = {}) {
  if (!configStore) throw new Error("createAppUiHandlers 需要有效的 configStore");

  function isWriteDisabled() {
    return env?.TWR_DISABLE_APP_WRITE_TOOLS === "1";
  }

  function listResources() {
    return [
      {
        uri: CONFIG_APP_URI,
        name: "TWR 全局配置中心",
        description: "Team-Work Runtime AGY 全局配置与模型池编辑界面",
        mimeType: CONFIG_APP_MIME,
        _meta: { ui: { prefersBorder: false } },
      },
    ];
  }

  async function readResource(uri) {
    if (uri !== CONFIG_APP_URI) {
      const err = new Error(`未知的资源 URI：${uri}`);
      err.code = -32002;
      throw err;
    }
    const htmlPath = env?.TWR_APP_HTML_PATH?.trim() || DEFAULT_HTML_PATH;
    const html = await fsp.readFile(htmlPath, "utf8");
    return {
      contents: [
        {
          uri: CONFIG_APP_URI,
          mimeType: CONFIG_APP_MIME,
          text: html,
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    };
  }

  async function buildState({ refreshAgy = false } = {}) {
    const storeState = configStore.getState();
    const modelsInfo = executionEngine
      ? await executionEngine.listModels({ refresh: Boolean(refreshAgy) })
      : {
          ok: true,
          dsh: { connected: false, profile: null, tiers: {}, warning: "执行引擎未就绪" },
          agy: { connected: false, models: [], configuredTiers: storeState.config.agyTiers, warning: "执行引擎未就绪" },
          mergedTiers: { junior: [], senior: [], expert: [] },
        };

    return {
      ok: true,
      readOnlyMode: isWriteDisabled(),
      exists: storeState.exists,
      corrupt: storeState.corrupt,
      configPath: storeState.configPath,
      runtimeSettingsPath: storeState.runtimeSettingsPath,
      updatedAt: storeState.updatedAt,
      config: storeState.config,
      effectiveRuntime: storeState.effectiveRuntime,
      agy: modelsInfo.agy,
      dsh: modelsInfo.dsh,
      mergedTiers: modelsInfo.mergedTiers,
    };
  }

  async function openConfig() {
    return buildState({ refreshAgy: false });
  }

  async function getState(args = {}) {
    return buildState({ refreshAgy: Boolean(args?.refreshAgy) });
  }

  async function saveConfig(args = {}) {
    if (isWriteDisabled()) {
      return {
        ok: false,
        code: "APP_WRITE_DISABLED",
        message: `当前处于只读降级模式（TWR_DISABLE_APP_WRITE_TOOLS=1），禁止通过 MCP 工具保存配置；请手动编辑 ${configStore.configPath}`,
      };
    }
    const targetConfig = args && typeof args.config === "object" && args.config !== null ? args.config : args;
    const forceOverwrite = Boolean(args?.forceOverwrite);
    const saved = await configStore.save(targetConfig, { forceOverwrite });
    const latestState = await buildState({ refreshAgy: false });
    return {
      ...latestState,
      saved: true,
      warnings: saved.warnings,
    };
  }

  return {
    listResources,
    readResource,
    openConfig,
    getState,
    saveConfig,
    isWriteDisabled,
  };
}
