/**
 * MCP Server instructions 与 3 个暴露工具定义：tw、tw-dispatch、tw-progress。
 */
export const MCP_INSTRUCTIONS = [
  "你正在通过 MCP 协议驱动 team-work-runtime (TWR) 工作流；以下宿主差异覆盖主 Skill 中的 DSH 原生表述：",
  "1. 每次调用 tw / tw-dispatch / tw-progress 时必须显式传入当前项目根目录绝对路径 projectRoot。",
  "2. 推进阶段或派发成员时使用 tw-dispatch 工具，直接传入 JSON 对象字段（task、projectRoot、ready、brief、note），不得把 DSH 原生 CLI argv 规则套用到 tw-dispatch，也不得查找不存在的 list_subagent_models。",
  "3. tw-dispatch 返回 nextAction=\"wait-children\" 后立即向用户简报一句话并结束本轮对话，等待外部唤醒通知或用户输入。",
  "4. 严禁自发轮询：仅当用户主动询问进展（例如“怎么样了”）或排查卡顿时，才允许调用一次只读 tw-progress。",
].join("\n");

export const TOOL_DEFINITIONS = Object.freeze([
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

export async function dispatchToolCall(name, args = {}, dispatcher) {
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
    default: {
      throw invalidParams(`未知的 MCP 工具：${name}`);
    }
  }
}
