import { execFile } from "node:child_process";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { AcpClient } from "./acp-client.mjs";

const execFileAsync = promisify(execFile);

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
  #checkTwBinary;
  #expectedVersion;
  #logger;

  constructor({
    connectStream,
    socketCandidates,
    checkTwBinary,
    expectedVersion,
    logger,
  } = {}) {
    this.#connectStream = connectStream;
    this.#socketCandidates = socketCandidates;
    this.#checkTwBinary = checkTwBinary ?? defaultCheckTwBinary;
    this.#expectedVersion = expectedVersion;
    this.#logger = logger;
  }

  get socketPath() {
    return this.#connectedSocketPath;
  }

  #resolveCandidates() {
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
          throw new Error(
            `无法连接 DSH Socket 插件（已尝试：${errors.join("; ")}）。请先启动已安装 dsh-plugin-acp-socket 的 DSH Desktop/Web，或设置 TWR_ACP_SOCKET。`,
          );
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
        await client.request("dsh/configure_connection", {
          agentPreset: "standard",
          denyTools: ["tw", "tw-dispatch"],
        });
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

  async #ensureInitializedClient() {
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
          .request("initialize", { protocolVersion: 1, clientCapabilities: {} })
          .then(() => {
            state.initialized = true;
          })
          .finally(() => {
            state.promise = null;
          });
      }
      await state.promise;
      if (!client.closed) return client;
    }
    throw new Error("DSH ACP 连接在握手期间反复关闭，初始化失败");
  }

  async readPlatformTiers() {
    const client = await this.#ensureClient();
    const res = await client.request("dsh/get_plugin_config", { id: "team-work-dsh" });
    if (!res?.found) {
      throw new Error("DSH 当前 Profile 未安装或未启用 team-work-dsh 插件；请先在 DSH 插件页启用并配置三档 tiers");
    }
    const tiers = res.value?.tiers ?? {};
    if (!tiers || typeof tiers !== "object" || Object.keys(tiers).length === 0) {
      throw new Error("DSH 中 team-work-dsh 插件尚未配置三档 tiers；请先在 DSH 插件设置页保存 junior/senior/expert 模型后重试");
    }
    return {
      platform: this.id,
      entryId: "team-work-dsh",
      profile: res.profile ?? "unresolved",
      tiers,
    };
  }

  async preflight(projectRoot) {
    await this.#checkTwBinary({ projectRoot, expectedVersion: this.#expectedVersion });
  }

  async launchOrResume({
    mode,
    cwd,
    sessionId,
    modelRef,
    title,
    prompt,
    onSessionBound,
    onProgress,
    onSettled,
  }) {
    const client = await this.#ensureInitializedClient();
    let targetSessionId = sessionId;

    if (mode === "new") {
      const targetModel = modelRef?.modelName ?? modelRef?.model;
      if (!modelRef?.provider || typeof targetModel !== "string" || !targetModel.trim()) {
        throw new Error("缺少有效的约定模型 modelRef（provider/modelName），拒绝回退到默认模型");
      }
      const created = await client.request("session/new", { cwd, mcpServers: [] });
      targetSessionId = created.sessionId;
      try {
        // 严格模型报错红线：切换失败立即销毁空会话并抛错，绝不回退其他模型。
        await client.request("session/set_config_option", {
          sessionId: targetSessionId,
          configId: "model",
          value: JSON.stringify([modelRef.provider, targetModel]),
        });
        if (modelRef.effort) {
          await client.request("session/set_config_option", {
            sessionId: targetSessionId,
            configId: "reasoning_effort",
            value: modelRef.effort,
          });
        }
        await client.request("dsh/session_rename", {
          sessionId: targetSessionId,
          title,
        });
        await onSessionBound?.(targetSessionId);
      } catch (error) {
        await client.request("session/close", { sessionId: targetSessionId }).catch(() => {});
        throw new Error(`成员会话准备或模型切换失败（已清理空会话，请检查 DSH 模型目录与配置）：${String(error?.message ?? error)}`);
      }
    } else if (mode === "followup") {
      if (!targetSessionId) {
        throw new Error("续派 followup 模式缺少目标 sessionId");
      }
      // 严禁对当前连接已激活的会话调 session/resume（DSH 必报 -32602 session is already active）
      if (title) {
        await client.request("dsh/session_rename", { sessionId: targetSessionId, title });
      }
      await onSessionBound?.(targetSessionId);
    } else if (mode === "resume") {
      if (!targetSessionId) {
        throw new Error("续派 resume 模式缺少目标 sessionId");
      }
      await client.request("session/resume", { sessionId: targetSessionId, cwd, mcpServers: [] });
      try {
        if (title) {
          await client.request("dsh/session_rename", { sessionId: targetSessionId, title });
        }
        await onSessionBound?.(targetSessionId);
      } catch (error) {
        await client.request("session/close", { sessionId: targetSessionId }).catch(() => {});
        throw error;
      }
    } else {
      throw new Error(`未知启动模式：${mode}`);
    }

    client.startTurn(targetSessionId, prompt, { onProgress, onSettled });
    return { sessionId: targetSessionId, started: true };
  }

  async inspectSession(sessionId) {
    const client = await this.#ensureClient();
    return client.request("dsh/session_status", { sessionId });
  }

  getCachedProgress(sessionId) {
    if (!this.#client || this.#client.closed) return null;
    return this.#client.getProgress(sessionId);
  }

  async closeSession(sessionId) {
    const client = await this.#ensureInitializedClient();
    await client.request("session/close", { sessionId });
  }

  close() {
    this.#client?.close();
    this.#client = null;
  }
}
