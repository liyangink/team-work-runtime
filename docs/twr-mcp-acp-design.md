# TWR 跨宿主 MCP+ACP 桥接与 DSH 同进程 Socket 插件架构及接口详细设计

> 状态：**M1/M2 已实施（双独立代码复核均 approve，已完成 AGY + DSH Desktop 真机基本流程联调）** · 兼容目标：DSH `>=0.2.2-rc.5`、MCP 标准客户端（首期适配 Antigravity）

**v2 / v2.1 / v2.2 修订说明**：根据独立技术专家（Expert）与独立架构挑战者（Challenger）两轮联合评审及 M0 全隔离真机 Spike 实测结果，补全了同进程会话装配/审批抢占/初始模型激活与按需延迟挂载/resume 沿用历史 preset/断连中止/协议帧分流/TWR 鉴权与 `inflightDispatches` 同源只读接缝、`platform` 字段扩展、全局对账索引、`ANTIGRAVITY_AGENTAPI_EXE` 首参 `"agentapi"` 契约、Wake Socket 与 Hook 跨进程载体规范。

---

## 1. 背景与目标

本方案旨在支持以 **Antigravity（Gemini 作为门面 Lead）** 为主工作入口，通过标准的 **MCP + ACP** 双层协议调度外部执行平台（首期对接 **DSH `>=0.2.2-rc.5`**）运行 `team-work-runtime`（TWR）多智能体研发工作流，并达成以下工程目标：

1. **业务工作区文件系统友好**：技能、MCP 配置、Sidecar、轻量化对账索引与排障日志全部全局化部署，不在目标业务仓库写入 `.dsh/skills/`、临时调度脚本或日志文件；目标工作区仅保留 TWR 唯一事实源 `.team-work/`。
2. **成员会话同进程只读观战与洞察**：依托 DSH 同进程 Socket 扩展，外部派发出的成员会话直接出现在独立运行的 `dsh-desktop` / `dsh-web` 窗口中，享受原生逐字流式刷新、`dsh-context` 上下文构成洞察与 `dsh/session_rename` 锁定标题（避免自建实时流看板；桌面/Web 观战约定为只读，如需人工干预须先告知 Lead）。
3. **对 `runtime-v3/` 仅做 2 处极小受控的临时兼容接缝**：
   - 不修改任何门禁逻辑、波次状态机、`public-view.mjs` 卡片公开视图或 `dsh/` 原生绑定代码（卡片视图已规划按 spec 文档改版，本次仅做极小临时兼容）：
     1. [runtime-v3/domain/caller-context.mjs](../runtime-v3/domain/caller-context.mjs) 新增 2 行 `withTerminalConfig(config, fn)`（`{ caller: null, config, surface: "cli" }`），保证 `nativeInvocation() === false` 并经 `AsyncLocalStorage` 隔离异步并发调用的配置快照（禁止改写全局 `process.env.TW_DSH_CONFIG`）；
     2. [runtime-v3/cli.mjs](../runtime-v3/cli.mjs) 新增极小只读临时兼容接缝 `readTerminalDispatchRecord(projectRoot, task, dispatchKey)`（标注 `TODO(spec-card-vNext)`）：在任务锁内复用 `inflightDispatches(projectRoot, task, stage, { includePrompt: true })` 与 `modelStaleForSession` 同源计算（并校验 `!controlledDispatch(d) && sha256(d.prompt) === d.lease?.deliveryRef?.digest`），按 `dispatchKey` 返回完整记录（`delivery`、`promptDigest`、`modelRef`、`expectedAgentId`、`continuation`、`rebuildsFreshSession`、`sessionReset`、`expectedAgentIdReleased`、`expectedAgentIdMissing`、`modelStaleForSession`、`mappedAgentId`、`registered`、`writerSafety`）。
4. **生产配置只读宿主 + 显式 `platform` 扩展**：
   - 生产环境**只从对应宿主平台读取配置**（DSH 侧经 `dsh/get_plugin_config({ id: "team-work-dsh" })` 直接复用 DSH 插件页保存的 `tiers`，不引入额外手配全局配置文件）；`TW_DSH_CONFIG` 环境变量仅保留给单元测试与离线评测注入。
   - 在 `mcp/` 配置模型与派发目标中显式携带独立 `platform` 字段（如 `"dsh"`，未来 `"codex"` / `"opencode"`），主平台保持裸 `provider` 字符串以与 DSH 原生任务双向兼容。
5. **空闲零轮询与主动唤醒**：`tw-dispatch` 异步秒返释放 Lead 对话，用户可自由切换话题；成员整波结算后通过 Antigravity 原生 Sidecar + `agentapi send-message` 自动唤醒原 Lead 对话，同时提供只读 `tw-progress` 应对用户主动追问进展。

---

## 2. 真机探针实证结论（DSH `0.2.2-rc.5` & Antigravity）

在进入接口详细设计与二次修订前，已完成基于运行包与仓内源码的只读核验（零代码改动、零模型请求）：

### 2.1 DSH `0.2.2-rc.5` 宿主实证
1. **`@deepseek-ai/dsh-acp` 接口就绪与对象流契约**：
   - 支持通过插件配置 `config.stream` 注入自定义双向流，但其消费的是 `@agentclientprotocol/sdk` 定义的**已解析 JSON-RPC 消息对象流** `{ readable: ReadableStream<AnyMessage>, writable: WritableStream<AnyMessage> }`，而非原始 Node 字节流；且 `dsh-desktop-runtime` 未将 `@agentclientprotocol/sdk` 暴露为直接依赖，外置插件不得假设能直接 `import` 该 SDK。
   - 完整实现标准 ACP v1 方法：`initialize`、`authenticate`、`session/new`、`session/list`、`session/resume`、`session/close`、`session/set_config_option`、`session/prompt`、`session/cancel`。
   - `model` 配置项值格式为 `JSON.stringify([provider, model])`，并严格校验 `reasoning_effort`。
   - 原生未提供设置会话标题的 RPC，需由外层基础设施补齐显式重命名扩展。
2. **`dsh-web-app` 预设机制与同进程无工具陷阱**：
   - `dsh-web-app`（`desktop` 与 `web` profile 底座）将全局平面工具（`tool-bash`、`tool-pwsh`、`tool-jobs`、`tool-fs`、`tool-fs-search`、`tool-skill`、`tool-subagent` 等）全部设 `disabled: true`，改为经 `agentPresets.mount(agentCtx, resolvedId)` 按会话挂载，并把 `agentPreset: resolvedId` 写入创建 header；`dsh-agent-preset-registry` 没有自动拦截 `ctx.agents.create` 的钩子。
   - 面向无头 `acp` profile 的 `dsh-acp` 默认**不调用** `agentPresets.mount`。因此在 Desktop/Web 同进程直接挂载 `dsh-acp` 时，必须由 `dsh-plugin-acp-socket` 包装 `agents.create` / `agents.resume` 补挂 `agentPresets`。
3. **连接级工具隔离原生支持（`ToolsService.restrict` & M0 实测证实）**：
   - `@deepseek-ai/dsh-tools` 原生支持在 scoped `agentCtx` 中调用 `agentCtx.tools.restrict({ deny })` 屏蔽全局注册工具（须传入 `agentCtx.tools.view(scopeOf(agentCtx)).restrictableNames` 与待屏蔽集合的交集，防止引用未安装插件工具名报错；`scopeOf` 来自 `@deepseek-ai/dsh-scope`）。
   - **M0.1 实测证实（S-B1）**：对照组（原版 `dsh-acp`）确缺失 `preset` 工具且保留冲突全局 `tw`；经 `session-adapter` 包装后，`preset` 工具正常可见、`agentPreset` 写入创建 header、全局 `tw`/`tw-dispatch` 被彻底屏蔽，且普通非 ACP 会话仍正常可见 `tw`/`tw-dispatch`（零污染）。
   - **句柄与服务名细节（M0.1 源码实测）**：`ctx.agents.create` / `ctx.agents.resume` 返回 `{ agent, dispose }` 句柄而非裸 `agent`（`sessionId = handle.agent.session.id`）；Cordis `ctx.plugin()` 返回的 `Fiber` 自身为 thenable 可直接 `await`（无 `.ready` 属性）；审批服务在宿主注册名为 `ctx.approval`（要求处于 `turn/start` 审计闭环内）。
4. **初始模型未选中报错与广告目录校验（M0.1 实测证实 S-B3）**：
   - `@deepseek-ai/dsh-agent-loop` 的 `createAgent` 不会自动读取 `ctx.agentDefaultModel`；M0.1 实测当不传初始 `provider`/`model` 时，`session/new` 返回 `configOptions: []`，随后调 `session/set_config_option` 精确返回 `-32602 Invalid params: this session has no model selection`。
   - `AcpModelControl.set()` 会先核对 `llm.listModels(provider)` 的广告目录；传入未在目录登记或不可用的模型时，精确返回 `-32602 Invalid params: unknown model option: ["<provider>","<model>"]`（故 `team-work-dsh.tiers` 配置的模型必须在 DSH Models 目录可见）。
5. **UI 审批抢先拦截与权限返回体结构（M0.1 实测证实 S-B2）**：
   - `@deepseek-ai/dsh-api-remotes` 在 DSH 启动时即监听 `approval/request`（`waterfall` 顺序）并推向界面弹窗。
   - **M0.1 实测证实（Cordis 源码 + S-B2）**：Cordis `Context.prototype.on(name, listener, options)` 第 3 参数同时支持 `{ prepend: true }` 与 boolean `true`；`session-adapter` 只需包装连接上下文的 `ctx.on("approval/request", listener, options)` 自动注入 `{ prepend: true }`，即可直接复用 `dsh-acp` 原生 `ownedRecord` / `drainUpdates` / `session/request_permission` 转发链路（无需重复实现审批转发），且经零 SDK 的 `TransformStream` 对象流与 NDJSON Response 帧实测解析为 `"allowed-once"`，同时普通非归属会话仍走原 UI 监听返回 `"rejected"`。
6. **断开清理中止在途回合、连接独立 `Fiber` 与恢复冲突（M0.1 实测证实 S-B4）**：
   - Socket 断开触发 `dsh-acp` `quiesce()` → `machine.cancel({ kind: "disposed" })`，实测彻底释放 `ctx.sessions` 内存会话并保留 JSONL 落盘事件（同时工作区可能遗留半成品改动）；重连 `session/resume` 后仍自动走 `session-adapter` 补挂 `preset` 并保持屏蔽冲突全局工具。
   - **M0.1 关键约束**：`ctx.extend({})` 与宿主共享根 `fiber`，断连时**严禁对 `ctx.extend({}).fiber` 调 `dispose()`**，每条 Socket 连接必须由独立的连接子 `Fiber` 与独立监听器 disposer 承载清理。
   - 当 `ctx.sessions.get(id)` 已在内存活跃（如用户在 DSH UI 点开历史会话）时，另一连接调 `session/resume` 实测精确返回 `-32602 Invalid params: session is already active: <sessionId>`。
7. **标题锁定、脱敏配置与持久化实证（M0.1 实测证实）**：
   - `ctx.sessionTitle.rename(session, title)` 在刚创建的空会话即可调用，写入 `source: { kind: "user" }` 锁死标题，默认按 80 字节 UTF-8 安全截断，空白字符串抛 `SessionTitleInvalidError`。
   - `ctx.settings.describe({ redactSecrets: true })` 仅返回已安装且处于激活态（`entry.fiber.state === 2`）的插件配置与 `revision`。
   - `dsh-session-persistence-jsonl` 在 `$DSH_HOME/sessions` 落盘；实测 `persistence.stat(sessionId)` 返回值**不含 `updatedAt` 字段**，须对 `location.path` 执行 `fs.stat().mtimeMs` 获取。

### 2.2 Antigravity 与 CLI 环境实证
1. **原生 `agentapi` 真实调用契约（M0.1 真机实测证实 A4）**：
   - 宿主环境注入 `ANTIGRAVITY_AGENTAPI_EXE`、`ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_PROJECT_ID`、`ANTIGRAVITY_CONVERSATION_ID` 等变量；
   - **M0.1 真机实证（踩坑实锤）**：`ANTIGRAVITY_AGENTAPI_EXE` 实际指向 `language_server` 二进制本体（`agentapi` 包装脚本内执行 `exec "$ANTIGRAVITY_AGENTAPI_EXE" agentapi "$@"`）。因此外部 Sidecar 调用时**第一个参数必须显式为 `"agentapi"`**（如 `execFile(ANTIGRAVITY_AGENTAPI_EXE, ["agentapi", "send-message", ...])` 或直接调 `agentapi`），**严禁直接传 `"send-message"` 而不带 `"agentapi"`**（否则会启动孤儿 `language_server` 进程挂死）；
   - 带首参 `"agentapi"` 后，已实机验证 `get-conversation-metadata` 成功连上本地 Language Server 并返回完整脱敏对话元数据；`GetAllPlugins` RPC 只读连通正常。
2. **MCP 进程模型与插件契约（M0.1 真机观察 A1–A3）**：
   - 通过本机 `ps` 只读观察到 Antigravity 下全局 MCP Server（如 `codebase-memory-mcp`）以**单常驻进程**形态运行，据此将 `PreToolUse` Hook 按 `(projectRoot, task)` 绑定 `conversationId` 升格为**默认主方案**（`ANTIGRAVITY_CONVERSATION_ID` 仅作独立进程兼容路径）。
   - AGY `mcp_config.json` **不展开 OS `$HOME` 环境变量**，仅支持 `${PLUGIN_ROOT}`、`${PLUGIN_DATA}` 与 `variables` 表单；插件内 MCP server 名会被命名空间化为 `<plugin>_<server>`。
   - AGY `sidecar.json` 必须全字段 `snake_case`（如 `restart_policy`、`display_name`、`agent_permissions`）；对于非 UI `command` sidecar，若需用户在 Automations 面板首次手动开启，须在安装说明中显式引导，严禁自动修改用户 `user_config.json`。
   - AGY `hooks.json` 中 `PreToolUse` 的 `matcher` 匹配去掉 `CORTEX_STEP_TYPE_` 前缀并小写的 step 类型。
   - 仓内发包检验 [scripts/test-pack.mjs](../scripts/test-pack.mjs#L19) 强制要求 `package.json.files` 内每个条目为普通文件（`isFile()`），禁止提交符号链接。
3. **成员终端 `tw` 可执行性**：
   - 实测本机全局 `PATH` 默认不一定包含 `tw`，而 DSH `shell-env` 停留在宿主平面；必须在派单前置探活成员执行环境中的 `tw` 可达性与版本一致性。

---

## 3. 两仓四层总体架构与文件树

### 3.1 架构与端到端数据流

```mermaid
flowchart LR
  User["用户（Antigravity 对话 / DSH Desktop 或 Web 只读观战）"] --> Lead["Antigravity (Gemini Lead + agy/ 原生 Skill)"]
  Lead -->|"Stdio MCP: tw / tw-dispatch / tw-progress"| McpServer["team-work-runtime/mcp/ (PlatformRegistry + Dispatcher)"]
  McpServer -->|"进程内调用 (withTerminalConfig / 只读投递读取)"| Core["runtime-v3/ (CLI / 锁 / 门禁 / .team-work/)"]
  McpServer -->|"Unix Socket (NDJSON): ACP v1 + dsh/*"| SockSrv["dsh-plugin-acp-socket (socket-server + acp-mux + session-adapter)"]
  SockSrv -->|"包装 agents (preset/restrict/prepend approval)"| DshAcp["宿主内置 @deepseek-ai/dsh-acp"]
  DshAcp -->|"共享内存 ctx.sessions / ctx.agents"| DshUI["独立运行的 DSH Desktop / Web（实时流 + dsh-context）"]
  DshAcp -->|"成员终端调用 tw deliver / review"| Core
  McpServer -.->|"整波结项 WaveSettledEvent (Unix Socket)"| WakeSidecar["team-work-runtime/agy/ Sidecar (twr-wakeup)"]
  WakeSidecar -.->|"agentapi send-message"| Lead
```

### 3.2 两仓目录规划

```text
仓库 1：dsh-plugin-acp-socket（独立通用 DSH 基础设施插件，兼容 DSH >=0.2.2-rc.5，与 TWR 零耦合）
├── package.json              # dsh.bundle.patch 指向 ./cordis.patch.yml；零依赖 @agentclientprotocol/sdk
├── cordis.patch.yml          # 注册 dsh-acp-socket 插件条目
├── README.md                 # 安装、配置与协议说明
├── src/
│   ├── index.js              # Cordis 插件入口（Config、socket 生命周期、按连接挂载）
│   ├── socket-server.js      # Unix Socket 监听、sun_path 校验、0600 权限、stale 清理、连接表
│   ├── acp-mux.js            # NDJSON 解析、JSON-RPC Request/Notification/Response 分流与背压写队列
│   ├── session-adapter.js    # 包装 agents（preset 挂载、tools.restrict、初始模型激活、prepend 审批拦截）
│   └── host-extensions.js    # 4 个通用宿主扩展 RPC（不含任何 TWR 概念）
└── tests/
    └── socket-acp.test.mjs   # Socket 生命周期、断连清理、Response 透传、preset/restrict 与扩展 RPC 单测

仓库 2：team-work-runtime（新增 PlatformBinding；runtime-v3/ 仅 2 处极小临时接缝）
├── bin/
│   └── tw-mcp.mjs            # 新增 CLI 启动壳（package.json bin."tw-mcp"）
├── runtime-v3/
│   ├── domain/caller-context.mjs  # 极小接缝 1：新增 2 行 withTerminalConfig(config, fn)
│   └── cli.mjs                    # 极小接缝 2：只读 readTerminalDispatchRecord（TODO(spec-card-vNext)）
├── mcp/                      # 通用平台中立 MCP + 多执行平台调度层（纯 Node 零新依赖）
│   ├── server.mjs            # Stdio MCP JSON-RPC 2.0 协议壳（可注入抽象流做内存单测）
│   ├── tools.mjs             # 暴露 tw、tw-dispatch、tw-progress 工具及 instructions
│   ├── dispatcher.mjs        # 推进编排、key 锁、同步预检、agent-map、外置索引对账、整波汇聚
│   ├── notifier.mjs          # 平台中立的结项事件通知出口（Socket + ACK 重试 / 空实现）
│   ├── label.mjs             # 复用并对齐 buildDispatchLabel（阶段·角色@包 · 简述 #任务名）
│   ├── logger.mjs            # 全局轮转 JSONL 排障日志（强制脱敏，不写业务工作区）
│   └── platforms/
│       ├── registry.mjs      # PlatformRegistry：显式 platform 路由配置拉取与派发
│       ├── acp-client.mjs    # 通用标准 ACP v1 客户端（JSON-RPC over Socket/Stdio + turn 级进展槽）
│       └── dsh-acp.mjs       # DshAcpPlatform (platform="dsh")：探测 sock、隔离工具、严格模型检查
├── agy/                      # Antigravity 宿主薄装配（标准 AGY Plugin，仓内禁止软链）
│   ├── plugin.json           # 插件清单
│   ├── mcp_config.json       # 启动 "tw-mcp"（不依赖越界相对路径；统一默认推导 wake.sock）
│   ├── sidecars/twr-wakeup/
│   │   ├── sidecar.json      # 全 snake_case AGY 原生 Sidecar 声明
│   │   └── index.mjs         # ~60 行：监听 ~/.team-work/agy-wake.sock + ACK 确认 → 调 agentapi send-message
│   ├── hooks.json            # 默认主方案：PreToolUse 写 ~/.team-work/agy-conv-map.json 绑定 (projectRoot, task) → conversationId
│   └── skills/team-work/     # 原生 AGY 薄层 Lead Skill（目录名与 frontmatter name 一致为 team-work）
└── tests/
    └── mcp-platform.test.mjs # MCP 协议、PlatformRegistry、并发隔离、严格切模、收敛唤醒与恢复单测
```

---

## 4. 接口契约 1：`dsh-plugin-acp-socket`（服务端）

### 4.1 插件配置（Cordis `Config`）

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 是否启用本地 Unix Socket 监听 |
| `socketPath` | `string` | `""`（自动推导） | 留空时推导为 `$DSH_HOME/acp-<profile>.sock`（`profile` 取 `ctx.get('profileContext')?.name ?? 'default'`） |
| `maxConnections` | `number` | `16` | 同时允许的本地客户端连接上限 |

### 4.2 传输层、多路分流与会话适配（`socket-server.js`、`acp-mux.js`、`session-adapter.js`）

1. **传输安全与生命周期（`socket-server.js`）**：
   - 监听前校验 `Buffer.byteLength(socketPath, "utf8") < 100`，防止 macOS `sun_path`（104 字节）静默截断并给出明确错误指引。
   - **Stale Socket 探活与清理**：目标 `.sock` 已存在时先 `net.createConnection` 探活；收 `ECONNREFUSED` / `ENOENT` 则 `unlink` 后新建 `listen`；连接成功则说明同 `profile` 已有活实例，记 warn 日志并跳过，不抢占。
   - `listen` 成功后立即设权限 `0o600`；插件 `dispose` 时拒收新连接、逐一销毁连接子作用域，再删除自身创建的 `.sock`。
2. **零依赖 NDJSON 多路分流（`acp-mux.js`）**：
   - 零依赖 `@agentclientprotocol/sdk`；入站字节流经 `StringDecoder("utf8")` + 行缓冲解码（单帧上限 **16 MiB**，超限断开报错），非法 JSON 返回 `-32700 Parse error`。
   - 用 Web `TransformStream` 构建已解析消息对象流 `{ readable, writable }` 传给 `dsh-acp` 的 `config.stream`。
   - **严格分流规则**：仅当 `typeof msg?.method === "string" && msg.method.startsWith("dsh/")` 时路由至 `host-extensions.js`；**其余所有合法 JSON-RPC Request、Notification 与客户端回发的 Response 帧（如 `session/request_permission` 回执，无 `method` 字段）一律透传写入 `dsh-acp` 对象流**。
   - 出站（`dsh/*` 响应与 `dsh-acp` 高频 `session/update`）经单串行写队列合并写入 `net.Socket`，并遵守 `socket.write()` 返回 `false` 时等待 `drain` 的背压控制。
   - **连接子 `Fiber` 隔离与按需延迟挂载（M0.1 实测 & 复审 C-1）**：每条 Socket 连接保持轻量直到收到**首个非 `dsh/*` 标准 ACP 请求**（如 `initialize`）时才校验默认模型并创建独立 Cordis 子 `Fiber` 挂载 `dsh-acp`（`ctx.plugin(...)` 返回的 `Fiber` 本身即为 thenable，直接 `await`，无 `.ready` 属性；Socket 建连瞬间或仅调用 `dsh/*` 扩展 RPC 时不挂载 `dsh-acp`）。Socket 断开时中止挂起写队列、关闭流、销毁该连接专属子 `Fiber` 与审批监听器 disposer（**触发 `dsh-acp` `quiesce()` 即中止本连接在途回合，已落盘事件保留**）。**严禁对 `ctx.extend({}).fiber` 调用 `dispose()`**（否则会连带释放父级根宿主）。
3. **同进程会话包装层（`session-adapter.js`，与 TWR 零业务耦合）**：
   - **定制 Preset 挂载与工具隔离（含复审 C-3）**：在向连接子 `Fiber` 挂载 `dsh-acp` 前，包装其 `ctx.agents.create` / `ctx.agents.resume`（注意 `create`/`resume` 返回 `{ agent, dispose }` 句柄，`sessionId = handle.agent.session.id`）的 `setup(agentCtx)` 钩子：
     - `agents.create`：若宿主存在 `ctx.get("agentPresets")`，按该连接 `dsh/configure_connection` 设定的 `agentPreset`（缺省为预设默认 `standard`）解析并执行 `await presets.mount(agentCtx, resolvedId)`，且将 `agentPreset: resolvedId` 写入创建 `meta`；
     - `agents.resume`（C-3）：若宿主存在 `ctx.get("agentPresets")`，**优先沿用该历史会话已记录的 `agentPreset`**（优先读取 `presets.presetForSession(session)` 或会话 `header.agentPreset`），仅当历史未记录时才回退连接配置的 `agentPreset`（或预设默认 `standard`）；
     - 若连接配置了 `denyTools`（任意由上层传入的全局工具名字符串数组），通过 `scopeOf(agentCtx)`（来自 `@deepseek-ai/dsh-scope`）取 `agentCtx.tools.view(scopeOf(agentCtx)).restrictableNames` 求交集，交集非空时调用 `agentCtx.tools.restrict({ deny })` 屏蔽冲突工具。
   - **初始模型激活红线（复审 C-1 按需校验）**：在连接**收到首个非 `dsh/*` 标准 ACP 请求**并准备挂载 `dsh-acp` 时，读取宿主当前默认模型选择 `ctx.get("agentDefaultModel")?.currentSelection()` 并经 `ctx.llm.resolveModelInfo()` 校验作为初始 `config.provider` / `config.model`（仅用于激活 `AcpModelControl`，外部派单随后仍须显式切换并校验目标模型）；**若宿主未配置有效默认模型，严禁猜测或自动回退到首个可用模型**，直接针对该请求 `id` 返回 JSON-RPC `-32005` 错误提示用户先在 DSH Models 页设置默认模型，且**不关闭 Socket、不缓存失败态**（允许用户继续调用 `dsh/*`，并在 DSH Models 页配置完成后于同连接重试）。
   - **归属会话审批优先拦截（复用原生转发）**：包装连接上下文的 `ctx.on("approval/request", listener, options)`，将 `dsh-acp` 内部注册的 `approval/request` 监听器自动加上 `{ prepend: true }`（并记录返回的 disposer 随连接关闭一并释放），从而排在 `dsh-api-remotes` 之前直接复用 `dsh-acp` 原生 `ownedRecord` / `drainUpdates` / `session/request_permission` 转发链路（期望回执 `{ outcome: { outcome: "selected", optionId: "allow-once" } }`）；非本连接会话经 `dsh-acp` 内置 `ownedRecord === undefined` 分支自动 `return next()` 交还宿主 UI，绝不干扰用户普通会话。
   - **严格零业务耦合边界**：`dsh-plugin-acp-socket` 不感知 `tw`、`tw-dispatch` 或 TWR 任何概念，只通过 `dsh/configure_connection` 通用原语提供能力，具体传参决策全部留在 `team-work-runtime/mcp/`。

### 4.3 四个通用宿主扩展 RPC（均与 TWR 零耦合）

> **错误码约定**：参数非法 `-32602`；目标会话不存在或非活跃 `-32004`；宿主服务/默认模型不可用 `-32005`。

| RPC 方法 | 请求 `params` | 成功 `result` | 内部实现与安全约束 |
| --- | --- | --- | --- |
| **`dsh/configure_connection`** | `{ agentPreset?: string, denyTools?: string[] }` | `{ ok: true, agentPreset: string \| null, denyTools: string[] }` | 设定当前 Socket 连接后续 `session/new` / `session/resume` 使用的 `agentPreset` 与连接级全局工具屏蔽列表 |
| **`dsh/get_plugin_config`** | `{ id: string }` | `{ found: boolean, profile: string, id: string, revision?: number, value?: object }` | 调用 `ctx.settings.describe({ redactSecrets: true })`，按 `ns === id` 匹配；**强制脱敏**。明确区分插件未启用/未安装（`found: false`）与已启用但未填配置（`found: true, value: { tiers: {} }`） |
| **`dsh/session_rename`** | `{ sessionId: string, title: string }` | `{ ok: true, sessionId: string, title: string }` | 检查 `ctx.get("sessionTitle")`（缺失返 `-32005`）与 `ctx.sessions.get(sessionId)`（缺失返 `-32004`），调 `rename` 返回真实清洗截断后（≤80 字节 UTF-8）的 `snapshot.title`；空标题异常 `SessionTitleInvalidError` 映射 `-32602` |
| **`dsh/session_status`** | `{ sessionId: string }` | `{ ownership: "owned-by-connection" \| "active-in-host-ui" \| "persisted-only" \| "not-found", state: "live" \| "persisted" \| "missing", running: boolean, cwd?: string, updatedAt?: number, lastEventAt?: number, stepCount?: number, lastToolName?: string, userMessageCount?: number }` | `ownership` 判定是否在当前连接 `ownedSessionIds` 或宿主 `ctx.sessions`；`running` 取 `ctx.agents.get(sessionId)?.status === "running"`；活跃会话通过 `session.snapshotEvents()` 提取步数、尾部工具名与用户消息数（仅计数、不回传正文）；非活跃会话查 `persistence.stat(sessionId)` 并对 `location.path` 执行 `fs.stat().mtimeMs` 取 `updatedAt` |

---

## 5. 接口契约 2：`team-work-runtime/mcp/`（通用基础设施）

### 5.1 MCP 握手与 3 个暴露工具

- **Server 元数据**：`name: "team-work-runtime"`，`version` 读取根 `package.json`。
- **`initialize.instructions`**（仅补齐 MCP 宿主差异，覆盖主 Skill 中 DSH 专属表述）：
  1. 每次调用 `tw` / `tw-dispatch` / `tw-progress` 均显式传入项目根绝对路径 `projectRoot`；
  2. 在 MCP 宿主下通过 `tw-dispatch` 工具（使用 JSON 对象字段 `task`、`ready`、`brief`、`note`、`projectRoot`）推进任务，禁止套用 DSH 原生 CLI argv 规则或查找 `list_subagent_models`；
  3. `tw-dispatch` 返回 `wait-children` 后立即向用户简报并结束当前对话回合等待结项唤醒；**严禁自发轮询**，仅当用户主动追问或排查超时时调用一次只读 `tw-progress`。

#### 工具 1：`tw`
- **入参 Schema**（M1 简化移除冗余 `platform` 字段；若 M0 确认 AGY 不支持 MCP `roots/list`，`projectRoot` 列为 `required`）：
  ```json
  {
    "type": "object",
    "required": ["args", "projectRoot"],
    "properties": {
      "args": { "type": "array", "items": { "type": "string" }, "description": "CLI 参数数组，参数与值各自独立一项" },
      "projectRoot": { "type": "string", "description": "项目根目录绝对路径" }
    },
    "additionalProperties": false
  }
  ```
- **边界与并发隔离**：禁止直接调 `dispatch-plan` / `dispatch-abort`（只允许查 help）；对于需要配置快照的命令，由 `PlatformRegistry` 解析出兼容快照对象（保留 `entryId: "team-work-dsh"`，同时在 MCP 层配置记录中携带独立 `platform` 字段）后，通过 `withTerminalConfig(configSnapshot, () => executeParsedCommand(...))` 在 `AsyncLocalStorage` 中并发隔离执行并经 `public-view.mjs` 投影输出。

#### 工具 2：`tw-dispatch`
- **入参 Schema**（与 [runtime-v3/help/contract.mjs](../runtime-v3/help/contract.mjs#L85) 同构，增加 `projectRoot`）：
  ```json
  {
    "type": "object",
    "required": ["task", "projectRoot"],
    "properties": {
      "task": { "type": "string" },
      "projectRoot": { "type": "string" },
      "ready": { "type": "string", "description": "当前实际 ready.ref" },
      "brief": { "type": "object", "additionalProperties": { "type": "string" }, "description": "slot → 业务 brief" },
      "note": { "type": "string", "description": "可选简短展示标签（拼入成员会话标题）" }
    },
    "additionalProperties": false
  }
  ```
- **出参**：沿用 TWR 公开卡视图（`viewVersion`、`stop`、`nextAction`、`pendingDecisions`、`ready`、`dispatched[]`、`leadRule`、`receipt`）。

#### 工具 3：`tw-progress`（只读实时进展查询）
- **入参 Schema**：`{ required: ["task", "projectRoot"], properties: { task, projectRoot }, additionalProperties: false }`。
- **出参结构**：与 v1 一致，为每个活跃成员返回 `{ key, role, package, title, sessionId, reported, runtimeState, elapsedSec, idleSec, currentAction, recentActions[<=5], contextTokens }`。
- **Turn 级隔离过滤**：`acp-client.mjs` 为每次 `startTurn` 维护 `activeTurnId`，仅消费当前活跃 turn 期间的 `session/update` 填入最近 5 条动作槽，防止用户在 DSH 桌面端观战时误发消息污染进展摘要；内存槽缺失时回退调用 `dsh/session_status` 补齐。

---

### 5.2 显式 `platform` 扩展与 `PlatformRunner` / `PlatformRegistry` 抽象

1. **配置源红线与 `platform` 字段设计**：
   - **生产环境**：只从目标宿主平台接口实时拉取配置（DSH 侧经 `dsh/get_plugin_config({ id: "team-work-dsh" })` 读取；`found: false` 或 `tiers` 为空时直接明确报错并引导用户在 DSH 插件配置页配置三档后重试，绝不回退读用户级全局配置文件或猜测默认值）。
   - **单测/离线测试**：当环境变量 `TW_DSH_CONFIG` 存在时作为显式测试注入快照优先使用（仅限测试路径）。
   - **显式 `platform` 字段**：在 `mcp/` 层配置结构体与派发目标中独立增加 `platform: string` 字段（如 `"dsh"`，未来 `"codex"` / `"opencode"`；禁止平台名使用保留字 `"tier"`）：
     ```ts
     interface PlatformConfigRecord {
       platform: string; // 例如 "dsh"，未来扩展 "codex" | "opencode"
       entryId: "team-work-dsh"; // 供当前 runtime-v3/dsh-map.mjs 兼容校验
       profile: string;
       tiers: Record<"junior" | "senior" | "expert", TierCandidate | TierCandidate[]>;
     }
     ```
     > **快照严格投影约束**：传给 `withTerminalConfig` 的 `configSnapshot` 对象**必须仅包含 `{ tiers, entryId: "team-work-dsh", profile }` 三个键**（[dsh-map.mjs:182](../runtime-v3/dsh-map.mjs#L182) 拒绝任何未知字段），`platform` 保留在 `mcp/` 层 `PlatformConfigRecord` 使用。
   - **主平台 `provider` 互操作约定**：主平台 `"dsh"` 的 `ModelRef.provider` 保持裸字符串（不加 `dsh:` 前缀），确保同一份 `.team-work/` 任务档案可以在 AGY+MCP 与 DSH 原生接管间无缝切换；未来仅对新增异构执行器引入 `<platform>:` 路由前缀或读取对应平台独立配置段。

2. **`PlatformRunner` 接口（原生兼容不同启动模型）**：

```ts
interface PlatformRunner {
  readonly id: string; // 如 "dsh"；未来可扩展 "codex" | "opencode"

  /** 从宿主自身接口实时拉取并校验三档 tiers（生产仅读宿主配置，绝不猜测） */
  readPlatformTiers(signal?: AbortSignal): Promise<PlatformConfigRecord | null>;

  /** 检查目标执行环境中依赖（如 tw CLI 可达性与版本）是否就绪 */
  preflight(projectRoot: string, signal?: AbortSignal): Promise<void>;

  /**
   * 创建新会话或恢复历史会话并立即投递正文（合并 prepare + prompt 以兼容 codex exec 等无空会话执行器）。
   * 必须在首条 prompt 发出前回调 onSessionBound(sessionId)，以便在 agent-map 写盘前先锁定映射。
   */
  launchOrResume(req: {
    mode: "new" | "resume";
    cwd: string;
    sessionId?: string;
    modelRef: { provider: string; modelName: string; effort?: string };
    title: string;
    prompt: string;
    onSessionBound: (sessionId: string) => Promise<void>;
    onProgress?: (update: ProgressEvent) => void;
    onSettled: (outcome: { stopReason: string; lastText?: string; error?: string }) => void;
  }): Promise<{ sessionId: string; started: true }>;

  /** 只读核对会话归属、活跃度与收单线索（用于恢复与 wait-inflight 对账） */
  inspectSession(sessionId: string): Promise<{
    ownership: "owned-by-connection" | "active-in-host-ui" | "persisted-only" | "not-found";
    state: "live" | "persisted" | "missing";
    running: boolean;
    lastEventAt?: number;
    stepCount?: number;
    lastToolName?: string;
    userMessageCount?: number;
  }>;

  /** 关闭/清理会话（用于模型校验失败或绑定前出错时立即销毁空会话） */
  closeSession(sessionId: string): Promise<void>;
}
```

---

### 5.3 `DshAcpPlatform` 调度、严格模型红线与 `wait-inflight` 对账

1. **Socket 发现与连接握手**：
   - 优先级：`env.TWR_ACP_SOCKET` → `$DSH_HOME/acp-desktop.sock` → `$DSH_HOME/acp-web.sock`（**必须执行实际 `net.connect` 探活**，遇 `ECONNREFUSED` 自动跳过残留死文件试下一个候选）。
   - M1 未连上直接返回带修复指引的明确报错；M2 可增加无头 `dsh --profile acp` 降级通道。
   - 连接建链并完成 `initialize` 后，**第一时间发送 `dsh/configure_connection({ denyTools: ["tw", "tw-dispatch"] })`**，从服务端隔离原生 TWR 工具，确保 ACP 成员一律经 `bash` 调用 `tw deliver` / `tw review`。
2. **派单前置检查（不通过直接报错停手）**：
   - 在项目环境探测 `tw` 可执行性与版本，若成员执行 `bash` 环境找不到 `tw` 或版本与当前 `tw-mcp` 不匹配，立即拒绝派单并输出修复命令（如全局安装/链接指引）。
   - 结合 `PlatformRegistry` 取得 `withTerminalConfig` 快照执行 `dispatch-plan`。
3. **首派严格模型校验与绑定时序（单 `dispatchKey` 锁，不持任务锁等模型）**：
   1. 调 `dispatch-plan --task <t> [--ready <r> --brief <b>] --json`；若遇决策卡/门禁/`needs-brief`/`wait-inflight` 走对应分支；
   2. 调临时兼容只读接口 `readTerminalDispatchRecord(projectRoot, task, key)`（含 `--emit-delivery` 冻结正文），在 `mcp/` 内存取得 `delivery`、`modelRef`、`expectedAgentId` 与续派标记（绝不经过 Lead）；
   3. 调 `DshAcpPlatform.launchOrResume({ mode: "new", ... })`：
      - 发 `session/new({ cwd, mcpServers: [] })` 获取服务端 UUID `sessionId`；
      - 发 `session/set_config_option({ sessionId, configId: "model", value: JSON.stringify([modelRef.provider, modelRef.modelName]) })`；
      - 若 `modelRef.effort` 存在，发 `session/set_config_option({ sessionId, configId: "reasoning_effort", value: modelRef.effort })`；
      - **严格模型报错红线**：`AcpModelControl.set()` 会校验 `llm.listModels(provider)` 广告目录；上述切模或推理等级设置只要失败（约定模型未在 DSH Models 目录登记、不可用或参数被拒，DSH 返回 `-32602`），**立即发 `session/close` 销毁该空会话、不写 `agents.json`、不注册 `mcp-inflight.json`，向 Lead 返回明确错误让用户干预，严禁回退或替用户换用其他模型**；
      - 发 `dsh/session_rename({ sessionId, title })` 锁定规范标题；
      - 触发 `onSessionBound(sessionId)` 调 `tw agent-map --task <t> --key <key> --agent <sessionId>` 落盘，并同步登记 `~/.team-work/mcp-inflight.json`；
      - 发送 `session/prompt({ sessionId, prompt: [{ type: "text", text: delivery }] })`（后台跟踪直到回合结算触发 `onSettled`）。
   4. 若部分包 `launchOrResume` 失败而其他包已启动，**仅将实际进入 `started` 的包计入本波汇聚，并立即在 `tw-dispatch` 回执返回 `failures > 0`、`nextAction: "recover"`**，防止整波汇聚因未启动的包永远不归零。
4. **`continuation` 与 `wait-inflight` 精准对账**：
   - 若 `dispatch-plan` 返回 `stop === "wait-inflight"` 或 `readTerminalDispatchRecord` 指向 `continuation: true`：
     - 先查 `inspectSession(sessionId)`：
       - `ownership === "owned-by-connection"`：可直接对活跃会话续投；
       - `ownership === "active-in-host-ui"`：说明用户在 DSH Desktop/Web 打开了该历史会话（调 `session/resume` 必报 `session is already active`），**立即停手并返回 `recover` 指引请用户先在 DSH UI 关闭/切离该会话或决策重开**；
       - `ownership === "persisted-only"`：安全调 `launchOrResume({ mode: "resume" })` 恢复；但若 `wait-inflight` 中 `userMessageCount === 0`（上次写完 `agent-map` 未及投出 `prompt` 即断连）或无法判定当前 `dispatchKey` 是否已收到，直接回报状态交 Lead 核实恢复，绝不盲目重复开新会话制造第二个写者。
5. **权限审批策略**：
   - 经 `dsh/session` 归属隔离拦截到本连接的 `session/request_permission` 请求后，首期按自动化策略返回 `{ outcome: { outcome: "selected", optionId: "allow-once" } }`，由 TWR 的 `deliver`/`review`/`gate` 同步核验磁盘字节摘要作为最终防线。

---

### 5.4 `Notifier`、全局轻量对账索引与看门狗

1. **整波汇聚与 `WaveSettledEvent`**：
   - `dispatcher.mjs` 按 `waveId` 跟踪**本次实际已进入 `started`** 的全部 `key`；待这批 `key` 全部回调 `onSettled` 后，调一次只读 `tw status` 汇总结果，发出 1 次 `WaveSettledEvent`（结构同 v1）。
   - 若某一成员发生早失败（如切模外进程异常崩溃/Socket 断开）或超过长静默阈值无任何 `session/update` 进展，看门狗通过日志与唤醒提示标明异常 `key`，防止其余成员正常跑完但整体静默失联。
2. **全局外置对账索引（`~/.team-work/mcp-inflight.json`）**：
   - **定位声明**：仅存于用户全局 `~/.team-work/`（绝不进入目标业务仓库），且**不是 TWR 权威状态**（唯一权威仍是业务仓库 `.team-work/`）；记录 `{ projectRoot, task, waveId, key, sessionId, socketPath, conversationId, priorUserMessageCount, startedAt }`。
   - 用于 `tw-mcp` 重启后核对前次因断连被 `dsh-acp` `quiesce()` 中止的在途成员：结合 `priorUserMessageCount` 与 `userMessageCount` 精确区分首派/续派“未投出正文”与“已投出未交卷”，且可凭 `conversationId` 主动经 `Notifier` 补发异常中断提醒并在工具调用或日志中提示 `recover`。
3. **Sidecar 通知可靠性（`notifier.mjs`）**：
   - 向 `TWR_WAKE_SOCKET` 发送 NDJSON 后等待 Sidecar 回复 `{ ack: true }`（若失败则短暂退避重试最多 3 次并记入排障日志）；未配置 `TWR_WAKE_SOCKET` 时降级为空实现不阻塞任务。

---

## 6. 接口契约 3：`team-work-runtime/agy/`（Antigravity 原生装配）

1. **`agy/plugin.json`**：符合 AGY 插件规范的清单文件。
2. **`agy/mcp_config.json`**：
   - 统一采用 `"command": "tw-mcp"`（前置全局安装/链接 `team-work-runtime`，避免单独安装 `agy/` 时越出 `${PLUGIN_ROOT}/..` 导致相对路径断链）；如使用插件包内置辅助脚本才使用 `${PLUGIN_ROOT}`，严禁使用不展开的 `$HOME`；
   - 不依赖与 Sidecar `ANTIGRAVITY_EXECUTABLE_DATA_DIR` 不一致且路径较长易超 `sun_path` 的 `${PLUGIN_DATA}`：`tw-mcp` 与 `twr-wakeup` 默认在 Node 内统一推导 `path.join(os.homedir(), ".team-work", "agy-wake.sock")`（`TWR_WAKE_SOCKET` 仅作可选覆盖）；
   - 文档显式注明该插件注册后的 MCP server 在 AGY 中可能被命名空间化为 `<plugin>_team-work-runtime`。
3. **`agy/sidecars/twr-wakeup/`**：
   - `sidecar.json` 严格使用全 **`snake_case`** 字段（`restart_policy: "always"`、`display_name`、`description`、`agent_permissions` 等）；非 UI `command` sidecar 如需首次在 Automations 面板手动启用，在安装说明中显式引导，绝不自动编辑 `user_config.json`；
   - `index.mjs` 默认监听 `path.join(os.homedir(), ".team-work", "agy-wake.sock")`（或可选 `TWR_WAKE_SOCKET`，`0600` + stale 清理 + `sun_path < 100` 校验），收到 `WaveSettledEvent` 立即回传 `{ ack: true }` 后组装中文进展简报并唤醒原 `conversationId`：**必须执行 `execFile(ANTIGRAVITY_AGENTAPI_EXE, ["agentapi", "send-message", ...])`（首参不可省，否则会误拉起 `language_server` 进程挂死）或直接调用 `agentapi` wrapper**。
4. **`conversationId` 透传机制（Hook 升为主方案 + 跨进程映射文件）**：
   - **主方案**：基于 M0.1 观察到 AGY 下全局 MCP Server 以单常驻进程运行，默认启用 `agy/hooks.json` 的 `PreToolUse` Hook，从 Hook stdin 提取 `conversationId` 并结合 `toolCall.args` 原子写入 `~/.team-work/agy-conv-map.json`（key 为 `${path.resolve(projectRoot)}\0${task}`，value 为 `{ conversationId, updatedAt }`，权限 `0600`，保留最近 64 条防膨胀）；常驻 `tw-mcp` 在 `tw-dispatch` 派发前实时读取该文件匹配（确保同仓库多对话并发不串台）；
   - **兼容路径**：当映射文件尚未命中时回退读取进程启动继承的 `ANTIGRAVITY_CONVERSATION_ID`。
5. **合规的原生 AGY Lead Skill（`agy/skills/team-work/SKILL.md`）**：
   - **禁止提交符号链接**（遵守 `scripts/test-pack.mjs` `isFile()` 红线），在 `agy/skills/team-work/` 提供薄层原生 `SKILL.md`（目录名与 frontmatter `name` 均为 `team-work`，内含必要约束与 `tw` / `tw-dispatch` / `tw-progress` 用法），核心工作流原则复用既有规则口径，避免因单文件软链导致 `references/*.md` 断链。

---

## 7. 可观测性与排障日志规范

保持 **“内存滚动槽（按 `activeTurnId` 隔离）+ 全局轮转 JSONL 日志”双轨制**，绝不向目标业务仓库写入任何日志：
- **内存滚动槽**：`acp-client.mjs` 仅记录当前 `activeTurnId` 下的最近 5 条工具动作摘要与 `contextTokens`。
- **全局轮转 JSONL**：默认 `~/.team-work/logs/tw-mcp.jsonl` 与 `~/.team-work/logs/agy-wakeup.jsonl`（单文件 5 MB 轮转、最多 3 份，强制脱敏正文、业务代码、API Key 与 `ANTIGRAVITY_CSRF_TOKEN`）。

---

## 8. 异常、并发与安全恢复矩阵

| 场景 | 保护机制与预期处置 |
| --- | --- |
| **宿主未设默认模型（初始激活失败）** | `dsh-plugin-acp-socket` 收到首个非 `dsh/*` 标准 ACP 请求时触发校验，缺失则针对该请求 `id` 返回 `-32005`（**不猜测或回退首个模型、不关 Socket、不缓存失败态**），提示用户先在 DSH Models 页配置后可直接重试 |
| **TWR 约定模型不可用或 `set_config_option` 失败** | `DshAcpPlatform` 立即 `session/close` 销毁空会话、**不写 `agents.json`、不退回其他模型**，向 Lead 报错要求用户干预配置后重推 |
| **成员执行环境缺失 `tw` 或版本不匹配** | `preflight` 在建会话前拦截报错，给出精确全局安装/链接指引 |
| **AGY 重启或 `tw-mcp` 断连重连** | 明确后果：Socket 断开会触发 `dsh-acp` `quiesce()` **中止本连接上在途成员回合**（已落盘事件保留，磁盘可能有半成品改动）；重连后由 `~/.team-work/mcp-inflight.json` + `.team-work/` + `dsh/session_status` 辅助 Lead 核实磁盘现场并走 `recover` |
| **用户已在 DSH UI 点开历史会话导致 `active-in-host-ui`** | `dsh/session_status` 明确识别，**拒绝盲调 `session/resume`**（否则撞 `session is already active`），直接返 `recover` 指引用户关闭 DSH UI 该会话标签后恢复 |
| **多包并行局部启动失败** | 仅实际 `started` 的包进入本波汇聚集合，立即返回 `failures > 0`、`nextAction: "recover"`，避免整波永久卡死 |
| **写完 `agent-map` 后发 `prompt` 前断连** | 下次 `wait-inflight` 结合 `ownership` 与 `userMessageCount` 排查，交 Lead `recover` 核实，不私自重开重复写者 |
| **成员结束未交卷或被用户在 DSH 点停** | `onSettled` 核实 `reported === false`（或 `cancelled` 终态），通知 Lead 附末尾短摘要交人/Lead 裁决 |
| **多包并行写入冲突** | 仍由 `runtime-v3` `tw plan` 路径互斥与 `withOwnerLock` 保障，`mcp/` 不绕过任何门禁 |

---

## 9. 分阶段实施与测试验收计划

### 阶段 M0：真机 Spike 门禁（M0.1 已全通过，M0.2 随 M2 联调收口）
1. **M0.1（已全部完成实测并零仓零配置污染清理）**：
   - **DSH `0.2.2-rc.5` 全隔离真机实测（S-B1 ~ S-B4）**：全部跑通，证实 `agentPresets.mount`、`ToolsService.restrict`、`ctx.on("approval/request", ..., { prepend: true })` + `TransformStream`/Response 帧透传、无默认模型 `-32602` 与未知模型 `-32602`、空会话 `sessionTitle.rename`、断连 `quiesce()` 释放与 `session/resume` 保留 preset/屏蔽、UI 活跃冲突 `-32602`、`persistence.stat` 无 `updatedAt` 须取 `mtimeMs`；同时抓出 `agents.create` 返回 `{ agent, dispose }`、连接独立子 `Fiber`、`scopeOf(agentCtx)`、`ctx.approval` 与 `AcpModelControl` 广告目录校验 5 项源码契约；
   - **AGY 宿主只读真机观察（A1–A4）**：实证 `ANTIGRAVITY_AGENTAPI_EXE` 首参必须传 `"agentapi"` 并验证 `get-conversation-metadata` 与 `GetAllPlugins` 连通性；通过本机 `ps` 观察确认 MCP Server 单常驻进程模型，将 `(projectRoot, task)` Hook 升格为主方案。
2. **M0.2（留待 M2 插件挂接阶段联调收口，不阻塞 M1）**：
   - 挂入实际插件后验证非 UI `command` Sidecar 首次自启体验、`send-message` 唤醒排队表现（`--as-user` vs 普通通知）、AGY `roots/list` 支持情况（M1 已预设 `projectRoot` 为 `required` 故安全无阻），以及 **实测 AGY `PreToolUse` 对插件 MCP 工具的真实 `toolCall.name` 与 `toolCall.args` 载荷以定死 `agy/hooks.json` `matcher`**。

### 阶段 M1：最小端到端闭环（优先验证主链路）
1. **仓库 1（`dsh-plugin-acp-socket`）**：
   - 完成 `socket-server.js`、`acp-mux.js`、`session-adapter.js`、`host-extensions.js`、`index.js`、`cordis.patch.yml`、`package.json`；
   - 跑通 `tests/socket-acp.test.mjs`（覆盖 `sun_path` 校验、stale 清理、Response 帧透传、背压、preset 挂载、工具 `restrict`、初始默认模型缺失 `-32005`、审批 `{ prepend: true }` 优先拦截及 4 个 `dsh/*` RPC）。
2. **仓库 2（`team-work-runtime` 最小兼容接缝 + `mcp/`）**：
   - 完成 `caller-context.mjs` `withTerminalConfig` 与 `cli.mjs` `readTerminalDispatchRecord` 临时接缝；
   - 完成 `bin/tw-mcp.mjs`、`server.mjs`、`tools.mjs`、`label.mjs`、`logger.mjs`、`dispatcher.mjs`、`platforms/registry.mjs`、`platforms/acp-client.mjs`、`platforms/dsh-acp.mjs`；
   - 跑通 `tests/mcp-platform.test.mjs`（覆盖并发 `AsyncLocalStorage` 隔离、约定模型不可用严格报错退出、`tw-progress` turn 隔离、`wait-inflight` 对账与 `active-in-host-ui` 保护）。
3. **M1 真机联调**：
   - DSH Desktop `0.2.2-rc.5` 启用 `dsh-plugin-acp-socket`（含配置好的 `team-work-dsh.tiers`）；AGY 启用 `tw-mcp`；
   - 跑通开单 → 意图卡 → 派发 1 个 Owner → DSH Desktop 侧栏秒现规范标题会话实时流式渲染 + `dsh-context` 同步 → 成员通过 `bash` 调 `tw deliver` 成功落盘。

### 阶段 M2：原生主动唤醒、全量回归与契约收口
1. 补齐 `mcp/notifier.mjs`（含 ACK 重试与看门狗）、`~/.team-work/mcp-inflight.json`（含 `conversationId` 与 `priorUserMessageCount`）对账、`agy/` 完整插件（`"tw-mcp"` 命令、`~/.team-work/agy-wake.sock`、`snake_case` sidecar、原生 `team-work` Skill、写 `~/.team-work/agy-conv-map.json` 的 `PreToolUse` Hook）、多包整波汇聚与 `continuation` 续派（并确认 `dsh/get_plugin_config` 读取的 `tiers` 来自 DSH Models 目录已登记模型）。
2. **契约与分层测试验收（严格遵循 `AGENTS.md`）**：
   - 同步更新 `package.json`（`bin` / `files`；**严守 `tests/repository-contract.test.mjs` 对 `package.json.scripts` 精确 5 键的锁定，不新增 npm script**）、`docs/file-inventory.json` 与 `scripts/test-plan.mjs`（登记 `tests/mcp-platform.test.mjs` 到 `unitNames`，把 `mcp`/`agy` 纳入 `inputDigest`）；
   - 确保 `agy/` 目录内无任何符号链接（满足 `scripts/test-pack.mjs` `isFile()` 校验）；
   - 运行 `npm test`（L1 全绿零跳过）+ `npm run prepublishOnly`（受控完整包与两次 pack 检验）；
   - 真机隔离端到端验收：多包派发 → Lead 切换其他话题 → 成员结束后 Sidecar 自动唤醒原对话 → 非作者评审与人工门结清。
