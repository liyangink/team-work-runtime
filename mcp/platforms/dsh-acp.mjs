import { execFile } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { AcpClient } from "./acp-client.mjs";

const execFileAsync = promisify(execFile);
const DEFAULT_CONTROL_TIMEOUT_MS = 5_000;
const DEFAULT_SETUP_TIMEOUT_MS = 20_000;
const VALID_TIER_KEYS = new Set(["junior", "senior", "expert"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateDshTiersStructure(tiers) {
  if (!isPlainObject(tiers)) {
    const err = new Error("DSH team-work-dsh.tiers 结构损坏：tiers 必须是 JSON 对象");
    err.code = "DSH_CONFIG_CORRUPT";
    throw err;
  }
  const keys = Object.keys(tiers);
  if (keys.length === 0) {
    const err = new Error("DSH 中 team-work-dsh 插件尚未配置三档 tiers；请先在 DSH 插件设置页保存 junior/senior/expert 模型后重试");
    err.code = "DSH_PLUGIN_UNCONFIGURED";
    throw err;
  }
  for (const key of keys) {
    if (!VALID_TIER_KEYS.has(key)) {
      const err = new Error(`DSH team-work-dsh.tiers 含未知档位键：${key}`);
      err.code = "DSH_CONFIG_CORRUPT";
      throw err;
    }
    const rawEntry = tiers[key];
    const candidates = Array.isArray(rawEntry) ? rawEntry : [rawEntry];
    if (candidates.length === 0) {
      const err = new Error(`DSH team-work-dsh.tiers.${key} 候选数组不能为空`);
      err.code = "DSH_CONFIG_CORRUPT";
      throw err;
    }
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!isPlainObject(c) || typeof c.provider !== "string" || !c.provider.trim() || typeof c.model !== "string" || !c.model.trim()) {
        const err = new Error(`DSH team-work-dsh.tiers.${key}[${i}] 缺少非空 provider/model`);
        err.code = "DSH_CONFIG_CORRUPT";
        throw err;
      }
      if (Object.hasOwn(c, "effort") && (typeof c.effort !== "string" || !c.effort.trim() || c.effort.trim() === "none")) {
        const err = new Error(`DSH team-work-dsh.tiers.${key}[${i}].effort 非法`);
        err.code = "DSH_CONFIG_CORRUPT";
        throw err;
      }
      if (Object.hasOwn(c, "family") && (typeof c.family !== "string" || !c.family.trim())) {
        const err = new Error(`DSH team-work-dsh.tiers.${key}[${i}].family 必须是非空字符串`);
        err.code = "DSH_CONFIG_CORRUPT";
        throw err;
      }
    }
  }
}

function connectUnixSocket(socketPath, timeoutMs = 800) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      try { sock.destroy(); } catch {}
      reject(new Error(`连接超时：${socketPath}`));
    }, timeoutMs);
    sock.once("connect", () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export async function defaultCheckTwBinary({ projectRoot, expectedVersion, execFileFn = execFileAsync } = {}) {
  try {
    const { stdout } = await execFileFn("tw", ["--version"], { cwd: projectRoot, timeout: 5000 });
    const actual = String(stdout ?? "").trim();
    if (!actual || (expectedVersion && actual !== expectedVersion)) {
      throw new Error(`成员终端 PATH 中的 tw 版本 (${actual || "unknown"}) 与当前 tw-mcp (${expectedVersion}) 不一致；请重新执行 npm link 或更新全局安装`);
    }
    return actual;
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw new Error("成员执行环境 PATH 中找不到 `tw` 可执行命令；请先在宿主机全局安装或 npm link team-work-runtime");
    }
    if (err?.code === "EACCES") {
      throw new Error("成员执行环境中的 `tw` 缺少可执行权限（EACCES）；请检查权限或重新 npm link");
    }
    if (err?.message?.includes("tw 版本")) throw err;
    throw new Error(`成员执行环境 ` + "`tw --version`" + ` 校验失败：${String(err?.message ?? err)}；请检查全局安装的 team-work-runtime`);
  }
}

/**
 * DshAcpPlatform：对接独立运行 DSH（>=0.2.2-rc.5）同进程 Socket 插件的执行平台实现。
 */
export class DshAcpPlatform {
  id = "dsh";
  #client = null;
  #connecting = null;
  #connectedSocketPath = null;
  #connectStream;
  #socketCandidates;
  #resolveSocketCandidates;
  #checkTwBinary;
  #expectedVersion;
  #logger;
  #controlTimeoutMs;
  #setupTimeoutMs;

  constructor({
    connectStream,
    socketCandidates,
    resolveSocketCandidates,
    checkTwBinary,
    expectedVersion,
    logger,
    controlTimeoutMs = DEFAULT_CONTROL_TIMEOUT_MS,
    setupTimeoutMs = DEFAULT_SETUP_TIMEOUT_MS,
  } = {}) {
    this.#connectStream = connectStream;
    this.#socketCandidates = socketCandidates;
    this.#resolveSocketCandidates = resolveSocketCandidates;
    this.#checkTwBinary = checkTwBinary ?? defaultCheckTwBinary;
    this.#expectedVersion = expectedVersion;
    this.#logger = logger;
    this.#controlTimeoutMs = controlTimeoutMs;
    this.#setupTimeoutMs = setupTimeoutMs;
  }

  get socketPath() {
    return this.#connectedSocketPath;
  }

  #resolveCandidates() {
    if (typeof this.#resolveSocketCandidates === "function") return this.#resolveSocketCandidates();
    if (typeof this.#socketCandidates === "function") return this.#socketCandidates();
    if (Array.isArray(this.#socketCandidates)) return this.#socketCandidates;
    const out = [];
    if (process.env.TWR_ACP_SOCKET?.trim()) out.push(process.env.TWR_ACP_SOCKET.trim());
    const dshHome = process.env.DSH_HOME?.trim() || path.join(os.homedir(), ".dsh");
    out.push(path.join(dshHome, "acp-desktop.sock"));
    out.push(path.join(dshHome, "acp-web.sock"));
    return [...new Set(out)];
  }

  async #ensureClient() {
    if (this.#client && !this.#client.closed) return this.#client;
    if (this.#connecting) return this.#connecting;

    this.#connecting = (async () => {
      let stream = null;
      let chosenPath = "memory-stream";
      if (typeof this.#connectStream === "function") {
        stream = await this.#connectStream();
      } else {
        const candidates = this.#resolveCandidates();
        const errors = [];
        for (const candidate of candidates) {
          try {
            stream = await connectUnixSocket(candidate);
            chosenPath = candidate;
            break;
          } catch (err) {
            errors.push(`${candidate}: ${err?.code ?? err?.message}`);
          }
        }
        if (!stream) {
          const offlineErr = new Error(
            `无法连接 DSH Socket 插件（已尝试：${errors.join("; ")}）。请先启动已安装 dsh-plugin-acp-socket 的 DSH Desktop/Web，或设置 TWR_ACP_SOCKET。`,
          );
          offlineErr.code = "DSH_OFFLINE";
          throw offlineErr;
        }
      }

      const client = new AcpClient(stream);
      client.onClose(() => {
        if (this.#client === client) {
          this.#client = null;
          this.#connectedSocketPath = null;
        }
      });

      // TWR 业务隔离决策保留在 TWR 自身：按连接屏蔽 DSH 原生 tw 与 tw-dispatch 工具，消除 AUTH_ACTOR_INVALID 死锁。
      try {
        await client.request(
          "dsh/configure_connection",
          {
            agentPreset: "standard",
            denyTools: ["tw", "tw-dispatch"],
          },
          { timeoutMs: this.#controlTimeoutMs },
        );
      } catch (err) {
        client.close(err);
        throw err;
      }
      // 注意：不在只读查配置时强制 initialize，若远端尚未配置默认模型，dsh/* 仍畅通。
      this.#client = client;
      this.#connectedSocketPath = chosenPath;
      return client;
    })();

    try {
      return await this.#connecting;
    } finally {
      this.#connecting = null;
    }
  }

  #clientInit = new WeakMap();

  async #ensureInitializedClient(signal) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const client = await this.#ensureClient();
      if (client.closed) continue;
      let state = this.#clientInit.get(client);
      if (!state) {
        state = { initialized: false, promise: null };
        this.#clientInit.set(client, state);
      }
      if (state.initialized) return client;
      if (!state.promise) {
        state.promise = client
          .request("initialize", { protocolVersion: 1, clientCapabilities: {} }, { timeoutMs: this.#setupTimeoutMs, signal })
          .then(() => {
            state.initialized = true;
          })
          .finally(() => {
            state.promise = null;
          });
      }
      try {
        await state.promise;
      } catch (err) {
        if (err?.code === "REQUEST_TIMEOUT" || err?.code === "ABORTED") {
          throw err;
        }
        if (client.closed) continue;
        throw err;
      }
      if (!client.closed) return client;
    }
    throw new Error("DSH ACP 连接在握手期间反复关闭，初始化失败");
  }

  async readPlatformTiers(signal) {
    let client;
    try {
      client = await this.#ensureClient();
    } catch (err) {
      if (!err.code && /无法连接|ECONNREFUSED|ENOENT|连接超时/.test(String(err?.message ?? ""))) {
        err.code = "DSH_OFFLINE";
      }
      throw err;
    }
    const res = await client.request(
      "dsh/get_plugin_config",
      { id: "team-work-dsh" },
      { timeoutMs: this.#controlTimeoutMs, signal },
    );
    if (!res?.found) {
      const err = new Error("DSH 当前 Profile 未安装或未启用 team-work-dsh 插件；请先在 DSH 插件页启用并配置三档 tiers");
      err.code = "DSH_PLUGIN_UNCONFIGURED";
      throw err;
    }
    if (!res.value || res.value.tiers === undefined || res.value.tiers === null) {
      const err = new Error("DSH 中 team-work-dsh 插件尚未配置三档 tiers；请先在 DSH 插件设置页保存 junior/senior/expert 模型后重试");
      err.code = "DSH_PLUGIN_UNCONFIGURED";
      throw err;
    }
    const tiers = res.value.tiers;
    validateDshTiersStructure(tiers);
    return {
      platform: this.id,
      entryId: "team-work-dsh",
      profile: res.profile ?? "unresolved",
      tiers,
    };
  }

  async preflight(projectRoot, { requireTwCli = true } = {}) {
    if (!requireTwCli) return;
    await this.#checkTwBinary({ projectRoot, expectedVersion: this.#expectedVersion });
  }

  async launchOrResume({
    mode,
    cwd,
    sessionId,
    modelRef,
    title,
    prompt,
    signal,
    onSessionBound,
    onProgress,
    onSettled,
  }) {
    const client = await this.#ensureInitializedClient(signal);
    let targetSessionId = sessionId;

    if (mode === "new") {
      const targetModel = modelRef?.modelName ?? modelRef?.model;
      if (!modelRef?.provider || typeof targetModel !== "string" || !targetModel.trim()) {
        throw new Error("缺少有效的约定模型 modelRef（provider/modelName），拒绝回退到默认模型");
      }
      const created = await client.request("session/new", { cwd, mcpServers: [] }, { timeoutMs: this.#setupTimeoutMs, signal });
      targetSessionId = created.sessionId;
      try {
        // 严格模型报错红线：切换失败立即销毁空会话并抛错，绝不回退其他模型。
        await client.request(
          "session/set_config_option",
          {
            sessionId: targetSessionId,
            configId: "model",
            value: JSON.stringify([modelRef.provider, targetModel]),
          },
          { timeoutMs: this.#setupTimeoutMs, signal },
        );
        if (modelRef.effort) {
          await client.request(
            "session/set_config_option",
            {
              sessionId: targetSessionId,
              configId: "reasoning_effort",
              value: modelRef.effort,
            },
            { timeoutMs: this.#setupTimeoutMs, signal },
          );
        }
        await client.request(
          "dsh/session_rename",
          {
            sessionId: targetSessionId,
            title,
          },
          { timeoutMs: this.#controlTimeoutMs, signal },
        );
        await onSessionBound?.(targetSessionId);
      } catch (error) {
        await client.request("session/close", { sessionId: targetSessionId }, { timeoutMs: this.#controlTimeoutMs }).catch(() => {});
        throw new Error(`成员会话准备或模型切换失败（已清理空会话，请检查 DSH 模型目录与配置）：${String(error?.message ?? error)}`);
      }
    } else if (mode === "followup") {
      if (!targetSessionId) {
        throw new Error("续派 followup 模式缺少目标 sessionId");
      }
      // 严禁对当前连接已激活的会话调 session/resume（DSH 必报 -32602 session is already active）
      if (title) {
        await client.request("dsh/session_rename", { sessionId: targetSessionId, title }, { timeoutMs: this.#controlTimeoutMs, signal });
      }
      await onSessionBound?.(targetSessionId);
    } else if (mode === "resume") {
      if (!targetSessionId) {
        throw new Error("续派 resume 模式缺少目标 sessionId");
      }
      await client.request("session/resume", { sessionId: targetSessionId, cwd, mcpServers: [] }, { timeoutMs: this.#setupTimeoutMs, signal });
      try {
        if (title) {
          await client.request("dsh/session_rename", { sessionId: targetSessionId, title }, { timeoutMs: this.#controlTimeoutMs, signal });
        }
        await onSessionBound?.(targetSessionId);
      } catch (error) {
        await client.request("session/close", { sessionId: targetSessionId }, { timeoutMs: this.#controlTimeoutMs }).catch(() => {});
        throw error;
      }
    } else {
      throw new Error(`未知启动模式：${mode}`);
    }

    client.startTurn(targetSessionId, prompt, { onProgress, onSettled });
    return { sessionId: targetSessionId, started: true };
  }

  async inspectSession(sessionId, signal) {
    const client = await this.#ensureClient();
    return client.request("dsh/session_status", { sessionId }, { timeoutMs: this.#controlTimeoutMs, signal });
  }

  getCachedProgress(sessionId) {
    if (!this.#client || this.#client.closed) return null;
    return this.#client.getProgress(sessionId);
  }

  getLastReply(sessionId) {
    if (!this.#client || this.#client.closed) return null;
    return this.#client.getLastReply(sessionId);
  }

  async cancelSession(sessionId) {
    if (!this.#client || this.#client.closed) return false;
    await this.#client.cancelTurn(sessionId);
    return true;
  }

  async closeSession(sessionId, signal) {
    const client = await this.#ensureInitializedClient(signal);
    await client.request("session/close", { sessionId }, { timeoutMs: this.#controlTimeoutMs, signal });
  }

  close() {
    this.#client?.close();
    this.#client = null;
  }
}
