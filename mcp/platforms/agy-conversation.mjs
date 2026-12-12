/**
 * AgyConversationPlatform：通过 Sidecar agy-rpc.sock 驱动 AGY 本平台异构成员会话。
 * - 严格禁止独立 effort 字段（报 AGY_EFFORT_UNSUPPORTED）；
 * - 新建单步调用 CreateConversation（带 prompt）后立即归档并毫秒级回调 onSessionBound；
 * - 续聊在 onSessionBound 刷新守卫后走 agentapi send-message。
 */
export class AgyConversationPlatform {
  id = "agy";
  #client;
  #createTimeoutMs;
  #sendTimeoutMs;
  #statusTimeoutMs;
  #logger;

  constructor({
    sidecarClient,
    createTimeoutMs = 20_000,
    sendTimeoutMs = 20_000,
    statusTimeoutMs = 8_000,
    logger,
  } = {}) {
    if (!sidecarClient || typeof sidecarClient.request !== "function") {
      throw new Error("AgyConversationPlatform 需要有效的 sidecarClient");
    }
    this.#client = sidecarClient;
    this.#createTimeoutMs = createTimeoutMs;
    this.#sendTimeoutMs = sendTimeoutMs;
    this.#statusTimeoutMs = statusTimeoutMs;
    this.#logger = logger;
  }

  async listModels({ force = false } = {}) {
    return this.#client.request(
      "agy/list_models",
      { force: Boolean(force) },
      { timeoutMs: this.#statusTimeoutMs, timeoutCode: "AGY_MODEL_LIST_UNAVAILABLE" },
    );
  }

  async createSession({ leadConversationId, title, model, prompt, tags }) {
    return this.#client.request(
      "agy/create_session",
      { leadConversationId, title, model, prompt, ...(tags ? { tags } : {}) },
      { timeoutMs: this.#createTimeoutMs, timeoutCode: "AGY_CREATE_UNKNOWN" },
    );
  }

  async sendTurn({ sessionId, prompt }) {
    return this.#client.request(
      "agy/send_turn",
      { sessionId, prompt },
      { timeoutMs: this.#sendTimeoutMs, timeoutCode: "AGY_SEND_UNKNOWN" },
    );
  }

  async inspectSession(sessionId, { includeLastReply = false } = {}) {
    return this.#client.request(
      "agy/session_status",
      { sessionId, includeLastReply: Boolean(includeLastReply) },
      { timeoutMs: this.#statusTimeoutMs, timeoutCode: "AGY_STATUS_TIMEOUT" },
    );
  }

  async launchOrResume({
    mode = "new",
    leadConversationId,
    sessionId,
    modelRef,
    title,
    prompt,
    tags,
    onSessionBound,
  }) {
    if (modelRef?.effort !== undefined && String(modelRef.effort).trim() !== "") {
      const err = new Error(
        `AGY 平台不支持独立 effort 参数（收到 effort=${modelRef.effort}）；请改用带推理强度后缀的确切 AGY <model-id>`,
      );
      err.code = "AGY_EFFORT_UNSUPPORTED";
      throw err;
    }

    if (mode === "new") {
      const targetModel = modelRef?.modelName ?? modelRef?.model;
      if (typeof targetModel !== "string" || !targetModel.trim()) {
        const err = new Error("AGY 新建成员缺少有效的 modelId");
        err.code = "AGY_MODEL_INVALID";
        throw err;
      }
      if (!leadConversationId || typeof leadConversationId !== "string") {
        const err = new Error("AGY 新建成员必须绑定有效的主对话 leadConversationId");
        err.code = "LEAD_CONV_UNBOUND";
        throw err;
      }
      const created = await this.createSession({
        leadConversationId,
        title,
        model: targetModel.trim(),
        prompt,
        tags,
      });
      await onSessionBound?.(created.sessionId);
      this.#logger?.info?.("agy-session-created", {
        sessionId: created.sessionId,
        detail: { archived: created.archived, model: targetModel.trim() },
      });
      return {
        sessionId: created.sessionId,
        projectId: created.projectId,
        archived: created.archived,
        started: true,
      };
    }

    if (mode === "followup" || mode === "resume") {
      if (!sessionId || typeof sessionId !== "string") {
        const err = new Error("AGY 续聊模式缺少目标 sessionId");
        err.code = "INVALID_PARAMS";
        throw err;
      }
      await onSessionBound?.(sessionId);
      const sent = await this.sendTurn({ sessionId, prompt });
      return {
        sessionId: sent.sessionId ?? sessionId,
        archived: sent.archived,
        started: true,
      };
    }

    throw new Error(`AGY 平台不支持启动模式：${mode}`);
  }
}
