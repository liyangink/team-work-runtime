import { getAppToolDefinitions } from "./app-ui.mjs";
import { consumeDirectCallBind } from "./panel-projection.mjs";

/**
 * MCP Server instructions 与工具定义：
 * - TWR 既定工作流：tw、tw-dispatch、tw-progress；
 * - 方向 A 纯异构直派：agent-models、agent-spawn、agent-followup、agent-status。
 */
export const MCP_INSTRUCTIONS = [
  "你正在通过 MCP 协议驱动 team-work-runtime (TWR) 工作流与异构子代理派发；以下宿主差异覆盖主 Skill 中的 DSH 原生表述：",
  "1. 每次调用 tw / tw-dispatch / tw-progress 时必须显式传入当前项目根目录绝对路径 projectRoot。",
  "2. 推进阶段或派发成员时使用 tw-dispatch 工具，直接传入 JSON 对象字段（task、projectRoot、ready、brief、note），不得把 DSH 原生 CLI argv 规则套用到 tw-dispatch，也不得查找不存在的 list_subagent_models。",
  "3. tw-dispatch 或 agent-spawn / agent-followup 返回 nextAction=\"wait-children\" 后立即向用户简报一句话并结束本轮对话，等待外部唤醒通知或用户输入。",
  "4. 严禁自发轮询：仅当用户主动询问进展（例如“怎么样了”）或排查卡顿时，才允许调用一次只读 tw-progress 或 agent-status。",
  "5. 日常无需 TWR 门禁的轻量并行任务可直接调用 agent-models / agent-spawn / agent-followup / agent-status 混合派发 DSH 与 AGY 模型。",
].join("\n");

export const TWR_TOOL_DEFINITIONS = Object.freeze([
  {
    name: "tw",
    description: "执行 TWR 规范 CLI 命令（open、intent、plan、decide、status、gate、models、roles 等；禁止直接调 dispatch-plan/dispatch-abort）。",
    inputSchema: {
      type: "object",
      required: ["args", "projectRoot"],
      properties: {
        args: {
          type: "array",
          items: { type: "string" },
          description: "CLI 参数数组，参数与值各自独立一项",
        },
        projectRoot: {
          type: "string",
          description: "项目根目录绝对路径",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tw-dispatch",
    description: "在任务锁内推进 TWR 阶段与派发成员（含同步模型校验、agent-map 绑定、DSH 同进程观战标题锁定与异步启动）。",
    inputSchema: {
      type: "object",
      required: ["task", "projectRoot"],
      properties: {
        task: { type: "string", description: "任务名" },
        projectRoot: { type: "string", description: "项目根目录绝对路径" },
        ready: { type: "string", description: "当前实际 ready.ref（首次或就绪变更后必填）" },
        brief: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "slot → 业务 brief 文本",
        },
        note: { type: "string", description: "可选简短展示标签（拼入成员会话标题）" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "tw-progress",
    description: "只读查询当前在途成员的实时进展摘要（仅限用户主动追问或排查超时使用，严禁轮询）。",
    inputSchema: {
      type: "object",
      required: ["task", "projectRoot"],
      properties: {
        task: { type: "string", description: "任务名" },
        projectRoot: { type: "string", description: "项目根目录绝对路径" },
      },
      additionalProperties: false,
    },
  },
]);

export const DIRECT_TOOL_DEFINITIONS = Object.freeze([
  {
    name: "agent-models",
    description: "只读发现当前可用模型与三档池（DSH 在线 tiers + AGY 实时模型列表与合并视图）。",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean", description: "是否强制刷新 AGY 在线模型缓存" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agent-spawn",
    description: "无门禁纯异构派发 1~8 个子代理（支持 DSH 与 AGY 模型混派，异步秒返，全员完结附摘要自动唤醒 Lead）。",
    inputSchema: {
      type: "object",
      required: ["projectRoot", "tasks"],
      properties: {
        projectRoot: { type: "string", description: "项目根目录绝对路径" },
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: {
            type: "object",
            required: ["model", "title", "prompt"],
            properties: {
              platform: { type: "string", enum: ["dsh", "agy"], description: "可选目标平台；省略时自动精确匹配或按 <provider>/<model> 推导" },
              model: { type: "string", description: "模型标识（DSH 为 <provider>/<model>，AGY 为 <model-id>，或 tier:junior|senior|expert）" },
              effort: { type: "string", description: "可选推理强度（仅 DSH 有效；AGY 传入即报 AGY_EFFORT_UNSUPPORTED）" },
              title: { type: "string", description: "成员会话显示标题" },
              prompt: { type: "string", description: "成员独立执行的完整指令正文" },
            },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agent-followup",
    description: "向已派发的原异构子代理会话继续发消息返工/追问（按不可覆盖归属锁防跨主对话串用）。",
    inputSchema: {
      type: "object",
      required: ["sessionId", "prompt"],
      properties: {
        sessionId: { type: "string", description: "目标成员 sessionId" },
        prompt: { type: "string", description: "续聊指令正文" },
        projectRoot: { type: "string", description: "可选项目根目录绝对路径" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agent-status",
    description: "按需查询纯异构子代理实时进展、读取末轮完整答复或请求取消（严禁循环轮询）。",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "单个成员 sessionId" },
        batchId: { type: "string", description: "批次 batchId" },
        projectRoot: { type: "string", description: "项目根目录绝对路径（未传 sessionId/batchId 时按当前主对话查最近批次）" },
        action: { type: "string", enum: ["status", "result", "cancel"], description: "查询状态 / 取完整末轮答复 / 取消" },
      },
      additionalProperties: false,
    },
  },
]);

export const TOOL_DEFINITIONS = Object.freeze([...TWR_TOOL_DEFINITIONS, ...DIRECT_TOOL_DEFINITIONS]);

export function getToolDefinitions({ includeDirect = true, includeAppUi = false, disableAppWrite = false } = {}) {
  return [
    ...TWR_TOOL_DEFINITIONS,
    ...(includeDirect ? DIRECT_TOOL_DEFINITIONS : []),
    ...(includeAppUi ? getAppToolDefinitions({ disableWrite: disableAppWrite }) : []),
  ];
}

function invalidParams(message) {
  const err = new Error(message);
  err.code = -32602;
  return err;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertAllowedKeys(args, allowedKeys, toolName) {
  if (!isPlainObject(args)) {
    throw invalidParams(`${toolName} 参数必须是 JSON 对象`);
  }
  const allowed = new Set(allowedKeys);
  for (const k of Object.keys(args)) {
    if (!allowed.has(k)) {
      throw invalidParams(`${toolName} 不支持未知参数：${k}`);
    }
  }
}

export async function dispatchToolCall(
  name,
  args = {},
  dispatcher,
  { executionEngine = null, appUi = null, env = process.env } = {},
) {
  const normalizedArgs = args === undefined ? {} : args;
  switch (name) {
    case "tw": {
      assertAllowedKeys(normalizedArgs, ["args", "projectRoot"], "tw");
      if (!Array.isArray(normalizedArgs.args) || normalizedArgs.args.some((a) => typeof a !== "string")) {
        throw invalidParams("tw 参数 args 必须是字符串数组");
      }
      if (typeof normalizedArgs.projectRoot !== "string" || !normalizedArgs.projectRoot.trim()) {
        throw invalidParams("tw 参数 projectRoot 必须是非空字符串");
      }
      return dispatcher.runTw({ args: normalizedArgs.args, projectRoot: normalizedArgs.projectRoot });
    }
    case "tw-dispatch": {
      assertAllowedKeys(normalizedArgs, ["task", "projectRoot", "ready", "brief", "note"], "tw-dispatch");
      if (typeof normalizedArgs.task !== "string" || !normalizedArgs.task.trim()) {
        throw invalidParams("tw-dispatch 参数 task 必须是非空字符串");
      }
      if (typeof normalizedArgs.projectRoot !== "string" || !normalizedArgs.projectRoot.trim()) {
        throw invalidParams("tw-dispatch 参数 projectRoot 必须是非空字符串");
      }
      if (normalizedArgs.ready !== undefined && typeof normalizedArgs.ready !== "string") {
        throw invalidParams("tw-dispatch 参数 ready 必须是字符串");
      }
      if (normalizedArgs.note !== undefined && typeof normalizedArgs.note !== "string") {
        throw invalidParams("tw-dispatch 参数 note 必须是字符串");
      }
      if (normalizedArgs.brief !== undefined) {
        if (!isPlainObject(normalizedArgs.brief) || Object.values(normalizedArgs.brief).some((v) => typeof v !== "string")) {
          throw invalidParams("tw-dispatch 参数 brief 必须是字符串映射对象");
        }
      }
      return dispatcher.runDispatch({
        task: normalizedArgs.task,
        projectRoot: normalizedArgs.projectRoot,
        ready: normalizedArgs.ready,
        brief: normalizedArgs.brief,
        note: normalizedArgs.note,
      });
    }
    case "tw-progress": {
      assertAllowedKeys(normalizedArgs, ["task", "projectRoot"], "tw-progress");
      if (typeof normalizedArgs.task !== "string" || !normalizedArgs.task.trim()) {
        throw invalidParams("tw-progress 参数 task 必须是非空字符串");
      }
      if (typeof normalizedArgs.projectRoot !== "string" || !normalizedArgs.projectRoot.trim()) {
        throw invalidParams("tw-progress 参数 projectRoot 必须是非空字符串");
      }
      return dispatcher.runProgress({ task: normalizedArgs.task, projectRoot: normalizedArgs.projectRoot });
    }
    case "agent-models": {
      if (!executionEngine) throw invalidParams(`未知的 MCP 工具：${name}`);
      assertAllowedKeys(normalizedArgs, ["refresh"], "agent-models");
      if (normalizedArgs.refresh !== undefined && typeof normalizedArgs.refresh !== "boolean") {
        throw invalidParams("agent-models 参数 refresh 必须是布尔值");
      }
      return executionEngine.listModels({ refresh: Boolean(normalizedArgs.refresh) });
    }
    case "agent-spawn": {
      if (!executionEngine) throw invalidParams(`未知的 MCP 工具：${name}`);
      assertAllowedKeys(normalizedArgs, ["projectRoot", "tasks"], "agent-spawn");
      if (typeof normalizedArgs.projectRoot !== "string" || !normalizedArgs.projectRoot.trim()) {
        throw invalidParams("agent-spawn 参数 projectRoot 必须是非空字符串");
      }
      if (!Array.isArray(normalizedArgs.tasks) || normalizedArgs.tasks.length === 0 || normalizedArgs.tasks.length > 8) {
        throw invalidParams("agent-spawn 参数 tasks 必须是包含 1~8 个任务的非空数组");
      }
      for (let i = 0; i < normalizedArgs.tasks.length; i++) {
        const t = normalizedArgs.tasks[i];
        assertAllowedKeys(t, ["platform", "model", "effort", "title", "prompt"], `agent-spawn.tasks[${i}]`);
        if (t.platform !== undefined && t.platform !== "dsh" && t.platform !== "agy") {
          throw invalidParams(`agent-spawn.tasks[${i}].platform 仅支持 "dsh" 或 "agy"`);
        }
        if (typeof t.model !== "string" || !t.model.trim()) {
          throw invalidParams(`agent-spawn.tasks[${i}].model 必须是非空字符串`);
        }
        if (t.effort !== undefined && typeof t.effort !== "string") {
          throw invalidParams(`agent-spawn.tasks[${i}].effort 必须是字符串`);
        }
        if (typeof t.title !== "string" || !t.title.trim()) {
          throw invalidParams(`agent-spawn.tasks[${i}].title 必须是非空字符串`);
        }
        if (typeof t.prompt !== "string" || !t.prompt.trim()) {
          throw invalidParams(`agent-spawn.tasks[${i}].prompt 必须是非空字符串`);
        }
      }
      const leadConversationId = await consumeDirectCallBind({ toolName: "agent-spawn", args: normalizedArgs, env });
      return executionEngine.spawnBatch({
        projectRoot: normalizedArgs.projectRoot,
        tasks: normalizedArgs.tasks,
        leadConversationId,
      });
    }
    case "agent-followup": {
      if (!executionEngine) throw invalidParams(`未知的 MCP 工具：${name}`);
      assertAllowedKeys(normalizedArgs, ["sessionId", "prompt", "projectRoot"], "agent-followup");
      if (typeof normalizedArgs.sessionId !== "string" || !normalizedArgs.sessionId.trim()) {
        throw invalidParams("agent-followup 参数 sessionId 必须是非空字符串");
      }
      if (typeof normalizedArgs.prompt !== "string" || !normalizedArgs.prompt.trim()) {
        throw invalidParams("agent-followup 参数 prompt 必须是非空字符串");
      }
      if (normalizedArgs.projectRoot !== undefined && typeof normalizedArgs.projectRoot !== "string") {
        throw invalidParams("agent-followup 参数 projectRoot 必须是字符串");
      }
      const leadConversationId = await consumeDirectCallBind({ toolName: "agent-followup", args: normalizedArgs, env });
      return executionEngine.followupSession({
        sessionId: normalizedArgs.sessionId,
        prompt: normalizedArgs.prompt,
        projectRoot: normalizedArgs.projectRoot,
        leadConversationId,
      });
    }
    case "agent-status": {
      if (!executionEngine) throw invalidParams(`未知的 MCP 工具：${name}`);
      assertAllowedKeys(normalizedArgs, ["sessionId", "batchId", "projectRoot", "action"], "agent-status");
      if (normalizedArgs.sessionId !== undefined && typeof normalizedArgs.sessionId !== "string") {
        throw invalidParams("agent-status 参数 sessionId 必须是字符串");
      }
      if (normalizedArgs.batchId !== undefined && typeof normalizedArgs.batchId !== "string") {
        throw invalidParams("agent-status 参数 batchId 必须是字符串");
      }
      if (normalizedArgs.projectRoot !== undefined && typeof normalizedArgs.projectRoot !== "string") {
        throw invalidParams("agent-status 参数 projectRoot 必须是字符串");
      }
      if (
        normalizedArgs.action !== undefined &&
        normalizedArgs.action !== "status" &&
        normalizedArgs.action !== "result" &&
        normalizedArgs.action !== "cancel"
      ) {
        throw invalidParams("agent-status 参数 action 仅支持 status | result | cancel");
      }
      if (!normalizedArgs.sessionId?.trim() && !normalizedArgs.batchId?.trim() && !normalizedArgs.projectRoot?.trim()) {
        throw invalidParams("agent-status 的 sessionId、batchId 与 projectRoot 至少填写一个");
      }
      const leadConversationId = await consumeDirectCallBind({ toolName: "agent-status", args: normalizedArgs, env });
      return executionEngine.queryStatus({
        sessionId: normalizedArgs.sessionId?.trim() || undefined,
        batchId: normalizedArgs.batchId?.trim() || undefined,
        projectRoot: normalizedArgs.projectRoot?.trim() || undefined,
        action: normalizedArgs.action ?? "status",
        leadConversationId,
      });
    }
    case "tw-config-open": {
      if (!appUi) throw invalidParams(`未知的 MCP 工具：${name}`);
      if (!isPlainObject(normalizedArgs)) throw invalidParams("tw-config-open 参数必须是 JSON 对象");
      return appUi.openConfig(normalizedArgs);
    }
    case "tw-app-get-state": {
      if (!appUi) throw invalidParams(`未知的 MCP 工具：${name}`);
      assertAllowedKeys(normalizedArgs, ["refreshAgy"], "tw-app-get-state");
      if (normalizedArgs.refreshAgy !== undefined && typeof normalizedArgs.refreshAgy !== "boolean") {
        throw invalidParams("tw-app-get-state 参数 refreshAgy 必须是布尔值");
      }
      return appUi.getState({ refreshAgy: normalizedArgs.refreshAgy === true });
    }
    case "tw-app-save-config": {
      if (!appUi) throw invalidParams(`未知的 MCP 工具：${name}`);
      assertAllowedKeys(normalizedArgs, ["config", "forceOverwrite", "schemaVersion", "runtime", "agyTiers"], "tw-app-save-config");
      if (normalizedArgs.forceOverwrite !== undefined && typeof normalizedArgs.forceOverwrite !== "boolean") {
        throw invalidParams("tw-app-save-config 参数 forceOverwrite 必须是布尔值");
      }
      return appUi.saveConfig(normalizedArgs);
    }
    default: {
      throw invalidParams(`未知的 MCP 工具：${name}`);
    }
  }
}
