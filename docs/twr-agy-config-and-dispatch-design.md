# TWR 跨平台执行引擎、纯异构派发、AGY 配置中心与观战面板详细设计方案（v2.1）

> 状态：**设计草案 v2.1（已完成对 v2.0 独立双评审 Expert & Challenger 全部意见的逐项修订，落实 MCP App `visibility: ["app"]` 既定边界，待复审定稿）** · 适用范围：`team-work-runtime`（`>=1.1.7`）· 兼容基线：[`docs/twr-mcp-acp-design.md`](twr-mcp-acp-design.md)

---

## 1. 演进背景、目标与不变边界

### 1.1 v2.0 → v2.1 关键工程修正摘要

在保留 **“下层公共 `ExecutionEngine` 底座 + 上层双薄入口（先通方向 A 纯异构派发，再无缝接回方向 B TWR Harness）”** 整体架构的前提下，v2.1 一次性闭合了 v2.0 双评审识别出的全部协议、并发、安全与分期工程缺口：

1. **Socket 与跨进程共享配置路径完全对齐现行代码**：
   - 保留既有短路径 **`~/.team-work/agy-wake.sock`**（对齐 `mcp/notifier.mjs`、`agy/sidecars/twr-wakeup/index.mjs`、`agy/README.md`，支持 `TWR_WAKE_SOCKET` 测试覆盖），绝不迁移至其他路径；
   - 新增代理 RPC Socket 固定短路径 **`~/.team-work/agy-rpc.sock`**（`0600`，校验 `< 100` 字节，支持 `TWR_RPC_SOCKET` 测试覆盖）；
   - 派生给 Sidecar 读日志开关的共享快照固定在双端共同可达的 **`~/.team-work/mcp/runtime-settings.json`**（`0600`，支持 `TWR_RUNTIME_SETTINGS_PATH` 覆盖，不放隔离的 `${PLUGIN_DATA}`），Step 2 同步为 Sidecar 补齐 `off | info | debug` 三档日志过滤。
2. **DSH ACP 请求超时语义与重试止损**：
   - 明确 **`session/prompt` 绝对不设 20s 超时**（它是 ACP v1 全回合阻塞 RPC，可持续数分钟至十几分钟，长回合由看门狗 `stallThresholdMs` 与显式 `session/cancel` 控制）；
   - 超时仅加在控制/ handshake / 查询短 RPC（5s：`dsh/configure_connection`、`dsh/get_plugin_config`、`dsh/session_status`、`dsh/session_rename`、`session/close`；20s：`initialize`、`session/new`、`session/resume`、`session/set_config_option`）；
   - `#ensureInitializedClient()` 遇 `REQUEST_TIMEOUT`/`AbortError` 立即终止重试并抛错，不对假死连接连发 3 次 `initialize`。
3. **方向 A `leadConversationId` 无竞态关联 + 独立不可覆盖归属锁**：
   - 为无 `task` 参数的方向 A 补充 `~/.team-work/mcp/direct-call-bind.json`（`PreToolUse` Hook 与 `tw-mcp` 之间按规范化参数摘要 + FIFO 队列作短时关联，无 Hook 的裸客户端生产环境下禁止同开 AGY 并发并明示约束）；
   - 将不可覆盖归属锁从 64 条展示窗口 `panel-sessions.json` 独立拆出为 **`~/.team-work/mcp/session-owners.json`**（`0600`，上限 2048 条，首次绑定不可覆盖），阻止旧记录被展示淘汰后引发跨主对话接管越权。
4. **运行时闭环、冷恢复与统一接口收口**：
   - 删除前版残留的未定义临时会话索引引用，给出统一持久化清单与 `ExecutionEngine` 状态归属；
   - 补全方向 A 重启冷恢复 `reconcileDirectInflightOnStartup()`、AGY 结束态 **“基线消息/步数增量 + `RUN_STATE_IDLE`”双条件判定**、DSH 末轮 64 KiB 内存与按需落盘缓存、`agentapi` **按 `conversationId` 分桶串行/跨会话并发**及长正文上限校验（H1/H1b 实测后按用户拍板确定单步 `CreateConversation` 带正文创建 + 立即归档/落盘防递归，续聊走 `agentapi send-message`）。
5. **Hook、MCP App 权限与分期顺序对齐**：
   - 将 `agy/hooks.json` matcher 更新与 `mcp/panel-projection.mjs` 前移至 Step 1；成员 Hook 对受控工具实行故障封闭（fail-closed）正向白名单并拦截 `tw-app-*`/`tw-config-open`，明示 Hook 不覆盖终端 bash；
   - 按产品定界保留 AGY 官方 `visibility: ["app"]` 给 `tw-app-*`，叠加 **`logDir` 受管根目录白名单** + 非 AGY 客户端环境开关降级；每期同步 `docs/file-inventory.json` 与 `scripts/test-plan.mjs`，Step 3 补齐隔离 `DSH_TEST_HOST` 下的 L2（`test:e2e`）与 `prepublishOnly` 验收。

### 1.2 适用环境与严格不变边界

- **使用场景前提**：本方案面向**本机单用户工作站**（同一本机操作系统账号下运行的 AGY、Sidecar 与 DSH），保留防递归、防工作区污染、防跨主对话串台与严格模型硬校验护栏，不引入脱离本机单人使用场景的多租户服务端鉴权体系。
- **零改动冻结模块**：
  1. `dsh-plugin-acp-socket` 本次零改动；
  2. `runtime-v3/`（门禁、波次机、落盘协议、`ModelRef` 四键契约）、`workflow/`、`team-work/`、`dsh/` 及 27 份出厂规则零改动；
  3. **业务工作区零污染**：配置、防递归守卫、调用关联、归属锁、观战投影、排障日志、结果缓存与 IPC Socket 全部落在 `${PLUGIN_DATA}` 或用户目录 `~/.team-work/`，严禁向业务仓库写入非 `.team-work/` 任务事实的运行文件；
  4. **严格模型红线**：无论方向 A 还是方向 B，指定模型不可用或档位缺失时必须立即报错交用户处理，绝不猜测或静默回退到其他模型；
  5. **配置主权隔离**：AGY 全局配置页仅编辑与保存 AGY 侧运行项与 `agyTiers`；DSH `team-work-dsh.tiers` 仅作折叠只读对照展示，不跨宿主改写。

### 1.3 前置实证依据与首测待证项

| 实证编号 | 已验证项 | 实测结论（已在本机真实宿主核实） |
| --- | --- | --- |
| **P-VAR** | `mcp_config.json` `variables` | 声明后首次加载即 `disabled: true`；`required`/`default` 被丢弃，无下拉框。故配置中心采用 MCP App 而非 `variables`。 |
| **P-ENV** | `tw-mcp` 进程环境变量 | `tw-mcp` 仅继承 `PATH`、`PLUGIN_DATA`、`PLUGIN_ROOT`；不继承 `ANTIGRAVITY_*` 凭据（由 Sidecar 持有）。 |
| **P-MODEL** | `ConversationService` 模型校验 | 传入无效 `model` 零推理消耗即返 HTTP 400 `invalid_argument`，错误体列出当前账号可用 `<model-id>`（含跨家族模型与推理强度后缀）。 |
| **P-ARCH** | `archived: true` 运行态影响 | 建对话后立即设 `archived: true`，左侧默认列表隐藏为 `0`，成员仍在后台约 4s 完成终端命令并至 `RUN_STATE_IDLE`；`includeArchived: true` 仍可查。 |
| **P-CONT** | `agentapi send-message` 续聊 | 不带 `--as-user` 的 `agentapi send-message <convId> <text>` 在约 2s 续派同一已归档对话完成第二轮回复，且保持 `archived: true`。 |
| **P-SDK** | Sidecar `AUX_PANE` 能力 | 核查内置插件 `swarm_board` 确认：AGY 为 Sidecar 提供 `sidecar_sdk`（`SidecarApp`），前端注入 `window.sidecar.conversationId`、`window.sidecar.fetch` 与 `window.sidecar.ui.toggleConversation`。 |
| **P-APP** | MCP App `visibility` 官方契约 | 依据 AGY 内置 `mcp-app-development` 技能规范：`_meta.ui.visibility: ["app"]` 工具对模型隐藏（仅 App 前端 `app.callServerTool()` 可见可用）。 |

| **P-H1** | AGY 首投触发（已实测 + 用户拍板） | 实测 `CreateConversation` 不传 `prompt` 虽返回 200，但不带 `--as-user` 的 `agentapi send-message` 不触发空对话首轮（`RUN_STATE_IDLE` 且 `transcript.jsonl` 0 行）。经用户确认：**新建 AGY 会话采用单步 `CreateConversation` 带 `prompt` 创建，拿回 `sessionId` 后立即设 `archived: true` 并毫秒级落盘防递归与归属**；原会话续聊走不带 `--as-user` 的 `agentapi send-message`（已实测 ~2s 完成）。 |
| **P-H1b** | `agentapi` 长正文与元数据字段 | `agentapi send-message --help` 仅支持位置参数 `<recipient_id> <content>`（无 stdin/文件传参），64 KiB argv 传入未触发 `E2BIG`；续聊设 `MAX_AGY_PROMPT_BYTES = 128 * 1024`（超限事前报 `AGY_PROMPT_TOO_LARGE`），新建走 HTTP JSON `CreateConversation`。`GetConversation` 仅含 `metadata.projectId` 与 `rootConversationId`（不含本地路径）。 |

**Step 2 首测仍需核实的 1 项宿主细节**：
1. **待证 H2（Step 2）**：目标版本 AGY 上 `tw-config-open`（`entrypoints: [{ type: "global" }]`）、内联页面 CSP 与 `_meta.ui.visibility: ["app"]` 模型侧隐藏/调用行为的实际生效情况。

---

## 2. 总体分层架构、持久化清单与双入口共享矩阵

```mermaid
flowchart TB
  User["用户（AGY 主对话 / 左侧全局配置页 / 右侧成员观战面板）"]

  subgraph TopEntries["上层双薄入口（各管各的业务，共享同一下层引擎）"]
    DirA["入口 1 · 方向 A（纯异构派发，无 TWR 门禁）<br/>agent-models / agent-spawn / agent-followup / agent-status<br/>状态：direct-inflight.json + agent-batch-settled"]
    DirB["入口 2 · 方向 B（TWR Harness）<br/>tw / tw-dispatch / tw-progress<br/>状态：.team-work/ 合同与锁 + mcp-inflight.json + wave-settled"]
  end

  subgraph Engine["下层公共底座（ExecutionEngine + 配置 + 双平台 Runner + 投影与守卫）"]
    CoreEng["ExecutionEngine<br/>并发受控启停 / DSH·AGY 路由 / AGY 双条件轮询 / 看门狗 / 末轮缓存 / 动态配置回调"]
    Cfg["config-store（${PLUGIN_DATA}/config.json）→ runtime-settings.json + MCP App UI"]
    DshRunner["DshAcpPlatform（Unix Socket + 控制RPC超时 + 64KiB 末轮缓存）"]
    AgyRunner["AgyConversationPlatform（via agy-rpc.sock）"]
    Owners["session-owners.json（不可覆盖归属锁）+ direct-call-bind.json（调用关联）"]
    Proj["panel-sessions.json（64条展示投影）+ member-convs.json（防递归名单）"]
  end

  subgraph Sidecar["twr-wakeup Sidecar（持有 ANTIGRAVITY_* 凭据）"]
    RpcSock["~/.team-work/agy-rpc.sock（0600，短连接 NDJSON）"]
    WakeSock["~/.team-work/agy-wake.sock（0600，异步通知 + ack）"]
    PaneUI["SidecarApp AUX_PANE（按 window.sidecar.conversationId 过滤）"]
  end

  User --> TopEntries
  User <-->|"global 全页"| Cfg
  User <-->|"AUX_PANE"| PaneUI

  DirA --> CoreEng
  DirB --> CoreEng
  CoreEng --> Cfg
  CoreEng --> DshRunner
  CoreEng --> AgyRunner
  CoreEng --> Owners
  CoreEng --> Proj
  CoreEng -.->|"batch / wave 结算或告警"| WakeSock

  AgyRunner <--> RpcSock
  RpcSock --> Sidecar
  WakeSock --> Sidecar
  PaneUI -->|"只读读取"| Proj
  PaneUI <-->|"window.sidecar.ui.toggleConversation"| User
```

### 2.1 全局与插件持久化文件清单（零幽灵文件，全部 `0600`）

除项目内 TWR 原有权威状态 `.team-work/` 外，运行期全部状态与投影文件统一如下表（彻底移除任何未定义文件名）：

| 逻辑名 | 物理路径（及测试覆盖 ENV） | 写入者 / 读取者 | 锁策略与容量淘汰规则 | 核心职责与唯一真相边界 |
| --- | --- | --- | --- | --- |
| **TWR 对话映射** | `~/.team-work/agy-conv-map.json`<br/>（`TWR_CONV_MAP_PATH`） | Hook 写 / `tw-mcp` 读 | 跨进程文件锁；LRU 64 条 | 仅方向 B 使用：`(projectRoot, task) -> leadConversationId`。 |
| **方向 A 调用关联** | `~/.team-work/mcp/direct-call-bind.json`<br/>（`TWR_DIRECT_CALL_BIND_PATH`） | Hook 入队 / `tw-mcp` 消费 | 跨进程文件锁；TTL 60s；上限 128 条（优先清过期） | 方向 A 无 `task` 参数：`callKey(tool, args) -> FIFO [{ conversationId, ts }]`，防同仓库多主对话并发串台。 |
| **不可覆盖归属锁** | `~/.team-work/mcp/session-owners.json`<br/>（`TWR_SESSION_OWNERS_PATH`） | `ExecutionEngine` 写/查 | 进程内写队列 + 文件原子替；上限 2048 条（仅淘汰最旧已结算非近期记录，不主动覆写现存键） | **安全基石**：`sessionId -> { leadConversationId, platform, mode, projectRoot, createdAt }`。首次写入不可覆盖，严禁 `followup` 跨主对话劫持或接管无主外部会话。 |
| **成员防递归名单** | `~/.team-work/mcp/member-convs.json`<br/>（`TWR_MEMBER_CONVS_PATH`） | `ExecutionEngine` 维护 / Hook 只读 | 跨进程文件锁；上限 256 条（**禁删 `status: "running"`**，结算即标 `done/failed/cancelled` 正常回收） | AGY 成员在首投前登记 `running`，拦截子会话再次调用 `agent-spawn`/`tw-dispatch`/`tw` 写命令/`tw-app-*`。 |
| **观战展示投影** | `~/.team-work/mcp/panel-sessions.json`<br/>（`TWR_PANEL_SESSIONS_PATH`） | `ExecutionEngine` 维护 / Sidecar 只读 | 进程内写队列 + 原子写；上限 64 条（禁删 `running`，优先淘汰最旧已结算） | **纯粹 UI 展示投影**（跨波同屏展示已交付 Owner 与运行中 Challenger），不作归属安全仲裁依据。 |
| **方向 A 在途索引** | `~/.team-work/mcp/direct-inflight.json`<br/>（`TWR_DIRECT_INFLIGHT_PATH`） | 方向 A 协调层读写 | 进程内写队列 + 原子写；仅存未结算 `batchId` | 记录方向 A 活跃批次与成员元数据，供 `tw-mcp` 重启后 `reconcileDirectInflightOnStartup()` 对账恢复。 |
| **DSH/AGY 末轮结果缓存** | `~/.team-work/mcp/direct-results/<sessionId>.json` | `ExecutionEngine` 结算落盘 / `agent-status(result)` 读 | 单文件原子写；LRU 最多 64 份，单份正文上限 64 KiB + `truncated` 标记 | 为 `dsh-plugin-acp-socket` 零改动前提下保留 DSH 末轮流式文本供 `agent-status(result)` 与重启后查阅。 |
| **TWR 在途索引（既有）** | `~/.team-work/mcp-inflight.json`<br/>（`TWR_INFLIGHT_INDEX`） | 方向 B `dispatcher.mjs` 读写 | 既有 `withIndexLock` 队列 | 原字段不变，向后新增可选 `platform` 与 `sendState`（支持 `AGY_SEND_UNKNOWN` 对账）。 |
| **AGY 配置中心 & 共享快照** | `${PLUGIN_DATA}/config.json`（回退 `~/.team-work/mcp/config.json`）<br/>`~/.team-work/mcp/runtime-settings.json`（`TWR_RUNTIME_SETTINGS_PATH`） | `config-store.mjs` 原子写；Sidecar 仅读后者 | `0600` 原子写；先写主文件，再尽力同步 `runtime-settings.json` | 权威配置由 `configStore` 持有并通过动态回调注入 `ExecutionEngine`；共享快照专供 Sidecar 读取日志目录与级别。 |

### 2.2 方向 A 与方向 B 的共享矩阵与职责隔离

| 层级 | `ExecutionEngine`（共用底座）负责 | 方向 A（纯派发入口）自己负责 | 方向 B（TWR `tw-dispatch`）自己负责 |
| --- | --- | --- | --- |
| **配置与模型合并** | 经注入的 `getAgyTiers()` / `resolveSocketCandidates()` / `getLogConfig()` / `getStallMs()` 动态读配置 | `agent-models` 直接输出 DSH/AGY 双边与合并视图 | `PlatformRegistry.resolveMergedConfigRecord()` 投影为 `{ tiers, entryId, profile }` |
| **启动与归属绑定** | 受控并发（同批并发上限 4）调用 Runner、写入 `session-owners.json`、`member-convs.json`、`panel-sessions.json` | 解析 `agent-spawn` 模型串/档位与家族去重；生成 `batchId` 写 `direct-inflight.json` | 从 `tw dispatch-plan` 读合同波次、冻结正文与 `promptDigest`；写 `mcp-inflight.json` |
| **回合监控与看门狗** | 统一 `watchTurn(handle)`：DSH 监听 `onSettled`，AGY 运行双条件轮询器；统一 `stallThresholdMs` 看门狗触发 `onStall` | 收到批内全部终态后抽取末轮摘要、写 `direct-results/`、发 `agent-batch-settled`（告警发 `agent-batch-stalled`） | 维持 `waveTracker.expectedKeys`、检查 `promptDigest`、收尾发 `wave-settled`（告警发 `wave-stall-warning`） |
| **续聊与状态** | `followupSession` 查 `session-owners.json` 校验归属、DSH 自动判定 `owned`/`resume`/拒忙、AGY 重刷 `member-convs.json` + 新基线 | 暴露 `agent-followup` 与 `agent-status(status/result/cancel)` | 续派合同解锁或返工包；`tw-progress` 只读展示波次进度 |

---

## 3. 上层入口 1：纯异构子代理派发 4 工具契约（方向 A）

新增工具与既有 `tw`/`tw-dispatch`/`tw-progress` 互不冲突；**无合同卡、无门禁、不调用或写入 `.team-work/`**，且调用 DSH 时传 `preflight(..., { requireTwCli: false })` 豁免全局同版本 `tw` CLI 强校验。

### 3.1 `leadConversationId` 无竞态关联协议

- **PreToolUse 关联写入**：`agy/hooks/record-conv.mjs` 在 `agent-spawn`、`agent-followup`、`agent-status` 调用前，提取 `conversationId` 及**规范化载荷**（工具名小写 + `projectRoot` 解析值 + `tasks`/`sessionId`/`batchId` 规范化 JSON，剔除可选缺省差异），算出 16 字节 `callKey`（sha256 前缀），在跨进程文件锁下追加进 `~/.team-work/mcp/direct-call-bind.json` 中 `callKey` 对应的 FIFO 队列（仅保留 60s 内且总条目不超过 128 条）。
- **`tw-mcp` 入口消费**：`tw-mcp` 收到 `agent-spawn`/`agent-followup`/`agent-status` 后，按完全相同的规范化函数算出 `callKey`，加锁 FIFO 弹出队列首条未过期 `conversationId`（单测支持 `TWR_TEST_LEAD_CONV_ID` 显式注入）。
- **无 Hook / 关联缺失降级边界**：
  - 若 `agent-spawn` 中包含 `platform === "agy"` 任务但未能解析出有效 `leadConversationId`，**直接拒绝并报错 `LEAD_CONV_UNBOUND`**（因无法跨 AGY 安全解析与校验 `projectId`，亦无法保障面板隔离与唤醒回流）；
  - 若全为 `platform === "dsh"` 且无绑定，允许作为只返启动句柄模式继续（记 `leadConversationId: null`、不发送 `wake.sock` 唤醒并在返回 `warnings` 明确提示未关联主对话）。

### 3.2 `agent-models`（发现可用模型）

- **入参**：`{ refresh?: boolean }`（可选）。
- **DSH 错误分类硬边界**（Step 1 即在 `dsh-acp.mjs` 落地）：
  - DSH Socket 不存在/拒绝连接/`DSH_PLUGIN_UNCONFIGURED`（未装 `team-work-dsh` 或尚未配 `tiers`）：`dsh.connected = false` 或 `tiers` 为空，保留清晰 `warning`，允许 AGY 侧单边继续；
  - DSH 返回 `tiers` 但结构损坏（非法类型、缺 `provider`/`model`、含未知档位或空候选数组）：记 `code: "DSH_CONFIG_CORRUPT"`，**绝不伪装为离线**，在 `dsh.error` 与 `agent-models` 显式报错要求修复 DSH 配置。
- **Step 1 → Step 2 一致性契约**：
  - Step 1 未接入 `configStore` 时，`agy.configuredTiers` 固定返回 `{ junior: [], senior: [], expert: [] }`，`agy.models` 从 Sidecar `agy/list_models` 实时获取；`mergedTiers` 按 DSH 优先合并可解析部分。

### 3.3 `agent-spawn`（单派或同批并行派发异构成员）

- **入参**：`{ projectRoot, tasks: [{ platform?, model, effort?, title, prompt }] }`（`tasks` 非空，上限 8；`ExecutionEngine` 启动并发上限 4）。
- **模型字符串与平台判定规则（消除全部歧义）**：
  1. 支持 `tier:junior|senior|expert`：按 `mergedTiers[tier]` 解析；若同批有多个 `tier:<tier>` 任务，在批内记录已用 `family`，按 `family` 多样性优先轮询挑选；**若解析结果为空（例如 Step 1 无 `agyTiers` 且 DSH 离线/未配），立即对该任务报 `TIER_UNRESOLVED`，绝不猜测“默认 DSH”**；
  2. 支持 `provider/model@effort` 语法糖拆解（兼容从 `tw models` 拷贝的字符串）：若同时显式传了不一致的 `effort` 字段立即报 `INVALID_MODEL_SPEC`；若解析后落到 `agy` 且带非空 `effort`，立即报 **`AGY_EFFORT_UNSUPPORTED`**，提示改用带强度后缀的确切 AGY `<model-id>`，绝不静默丢弃；
  3. 当 `platform` 省略且不是 `tier:` 时：先精确匹配当前已缓存的 AGY `models[].id`（允许 AGY 模型 ID 本身含 `/`）；未命中再对含 `/` 的按 `"dsh"` 解析（`<provider>/<modelName>`）；其余明确报错 `MODEL_PLATFORM_AMBIGUOUS`。
- **回执与零启动保护**：
  - **全部任务校验/启动失败（0 个已启动）**：返回 `{ ok: false, batchId: null, nextAction: "fix-and-retry", dispatched: [], failures: [...] }`，**绝不写入 `direct-inflight.json`，绝不返回 `wait-children`**；
  - **至少 1 个已启动**：生成 `batchId`、写 `direct-inflight.json` 与 `panel-sessions.json`，返回 `{ ok: true, batchId, nextAction: "wait-children", dispatched: [...], failures: [...] }`（`failures` 非空时在顶层附 `partialFailure: true` 提醒 Lead 按需补派失败项）。
- **整批结算唤醒**：全部已启动成员均终态后，抽取每人**末轮答复摘要**（单人上限 600 UTF-8 字节、脱敏截断），完整全文（上限 64 KiB）写入 `~/.team-work/mcp/direct-results/<sessionId>.json`，更新 `panel-sessions.json` 与 `member-convs.json` 为 `done`/`failed`，如有有效 `leadConversationId` 则经 `agy-wake.sock` 发 `agent-batch-settled` 自动唤醒原 Lead（不需等用户再问）。

### 3.4 `agent-followup`（原会话续聊/返工）

- **入参**：`{ sessionId, prompt, projectRoot? }`。
- **不可覆盖归属硬校验**：
  - 先查持久化 `session-owners.json`：不存在直接拒 **`SESSION_OWNER_UNKNOWN`**（不接管未登记的外部历史会话）；若已绑定 `leadConversationId` 非空且与当前调用方不一致，直接拒 **`SESSION_OWNERSHIP_MISMATCH`**。
- **双平台分路径**：
  - **DSH 成员**：查询 DSH 连接活跃表 + `dsh/session_status`：
    - 在当前连接已持有：`mode = "followup"`；
    - 仅持久化在盘：`mode = "resume"`（需提供有效 `projectRoot` 或取自 `session-owners.json` 保存的原 `projectRoot`）；
    - 正被 DSH 宿主 UI/其他实例活跃占用：直接拒 **`DSH_SESSION_BUSY_IN_UI`**，不误调 `session/resume`；
  - **AGY 成员**：先检查 `member-convs.json` 确保该 `sessionId` 重刷/保持 `status: "running"`，记录发消息前 `baselineStepCount` 与 `baselineAssistantCount`，再调 `agy/send_turn`。

### 3.5 `agent-status`（按需查进展 / 取完整回复 / 取消）

- **入参**：`{ sessionId?, batchId?, projectRoot?, action?: "status" | "result" | "cancel" }`（默认 `"status"`；`sessionId`/`batchId` 至少填一个，或仅传 `projectRoot` 查当前关联 `leadConversationId` 所属最近批次）。
- **三种动作契约**：
  - `"status"`：只读返回各成员 `status`（`running|done|failed|cancelled`）、`stepCount`、`lastActivity`、耗时与批结算情况；
  - `"result"`：读取末轮完整答复（带 64 KiB 上限与 `truncated` 标志）：
    - **AGY 成员**：按需调 `agy/session_status({ sessionId, includeLastReply: true })` 从本地 `transcript.jsonl` 末条助手消息读取；
    - **DSH 成员**：优先从内存 `acp-client` 槽缓存读（已从 400 字符扩充至 **64 KiB**），次选读已结算写入的 `~/.team-work/mcp/direct-results/<sessionId>.json`；若为历史未缓存会话，如实返回 `code: "RESULT_NOT_CACHED"` 并提示在 DSH 客户端侧栏查看（**不承诺未实现的 DSH JSONL 解析**）；
  - `"cancel"`：
    - 先按 `session-owners.json` 校验调用方归属（`SESSION_OWNERSHIP_MISMATCH` 拒止）；
    - **DSH 成员**：仅发送标准 `session/cancel` 请求并在本地标 `cancelled`，**严禁断开共享 DSH Unix Socket 连接**（否则会连坐误杀同进程其余并行会话）；
    - **AGY 成员**：停止本地轮询跟踪、置 `panel-sessions.json` 与 `member-convs.json` 状态为 `cancelled`，并在返回值明确携带 `{ localCancelled: true, hostStopRequired: true, message: "AGY 后端仍在运行的轮次无法由 CLI 强制中止，若需立即停机请点击侧栏停止按钮" }`。

---

## 4. 下层公共底座：`ExecutionEngine`、双 Socket 与 AGY/DSH 运行时

### 4.1 Socket 双通道分离（100% 保持既有短路径）

1. **`~/.team-work/agy-wake.sock`（既有通知通道，零路径变更）**：
   - 继续使用既有路径与 `{"ack":true}\n` 单向事件协议（支持 `TWR_WAKE_SOCKET` 覆盖），新增 `"agent-batch-settled"` 与 `"agent-batch-stalled"` 两种事件；
2. **`~/.team-work/agy-rpc.sock`（新增代理 RPC 通道）**：
   - 由 `twr-wakeup` Sidecar 同进程监听（支持 `TWR_RPC_SOCKET` 覆盖），目录与文件权限 `0600`，校验 `< 100` UTF-8 字节，启动先 `connect` 探活再清理陈旧文件；
   - **一连接一请求**短连接 NDJSON（单帧上限 `4 MiB`），客户端读/写超时（查询 8s、创建/发送 20s），超时即刻销毁 Socket，绝不复用半残连接。

### 4.2 Sidecar `agy-rpc.sock` 代理契约与队列并发改造

| 方法名 | 入参 `params` | 核心行为 | 返回 `result` | 错误映射 |
| --- | --- | --- | --- | --- |
| `agy/list_models` | `{ force?: boolean }` | 5 分钟进程内缓存；无缓存或 `force: true` 时用哨兵无效模型名调 `CreateConversation` 解析 HTTP 400 `available models:` 并推导 `family`，零推理消耗。 | `{ models: [{ id, family }], fetchedAt, cached }` | `AGY_MODEL_LIST_UNAVAILABLE` |
| `agy/create_session` | `{ leadConversationId, title, model, prompt, tags? }` | 1) 通过 `GetConversation(leadConversationId)` 提取真实 `metadata.projectId`（**绝不回退 `ANTIGRAVITY_PROJECT_ID` 猜测**）；<br>2) 单步调用 `CreateConversation({ projectId, title, model, tags, prompt: [{ text: prompt }] })` 建会话并触发首轮；<br>3) 立即 `UpdateConversation({ archived: true })` 归档隐藏。 | `{ sessionId, projectId, archived }` | `AGY_PROJECT_UNRESOLVED` / `AGY_MODEL_INVALID` / `AGY_CREATE_UNKNOWN`（请求超时）/ `AGY_AUTH_OR_LS_ERROR` |
| `agy/send_turn` | `{ sessionId, prompt }` | 仅用于原会话续聊：事前校验字节数 `<= MAX_AGY_PROMPT_BYTES`（128 KiB）；走 **按 `sessionId` 分桶串行、不同 `sessionId` 间并发（上限 8）** 的发送器执行不带 `--as-user` 的 `agentapi send-message`；复核维持 `archived: true`。 | `{ sessionId, archived }` | `AGY_PROMPT_TOO_LARGE` / `AGY_SEND_FAILED` / `AGY_SEND_UNKNOWN` |
| `agy/session_status` | `{ sessionId, includeLastReply?: boolean }` | 并行读取 `GetConversation` 与 `<appData>/brain/<sessionId>/.system_generated/logs/transcript.jsonl`（若末条含 `truncated_fields: ["content"]` 则按 0-based 行号回读 `transcript_full.jsonl`），只把 `source === "MODEL" && type === "PLANNER_RESPONSE" && content` 计入助手回复并抽取 `runState`、`stepCount`、`assistantCount`、`lastActivity` 及按需 `lastReplyPreview`/`lastReplyFull`。 | `{ exists, sessionId, runState, running, stepCount, assistantCount, lastActivity, title, updatedAtMs, lastReplyPreview?, lastReplyFull?, lastReplyTruncated? }` | `404` 返回 `{ exists: false, runState: "MISSING", running: false }` |

- **AGY 结束态双条件轮询与防早判**：
  - `ExecutionEngine` 在发送新轮前记录当前 `baselineStepCount` 与 `baselineAssistantCount`（首派基线为 `0`）；
  - 发送成功后启动每会话轮询（起始间隔 1.5s，5 轮后退避至 3s；单次查询 8s 超时，允许单次瞬时读失败连续 3 次以内不结算）；
  - **结项判定双条件**（满足其一即收敛，破除刚发完尚在 `IDLE` 的早判竞态）：
    1. `runState === "RUN_STATE_IDLE"` **且** `assistantCount > baselineAssistantCount`；
    2. 或轮询过程中曾观测到 `running === true`，随后回到 `runState === "RUN_STATE_IDLE"` **且** `stepCount > baselineStepCount`；
  - 若连续 60s 既未观测到 `running === true` 又无任何步数增量，判超时异常 `AGY_TURN_NOT_STARTED` 并结算报失败告警。
- **首投毫秒级落盘时序**：`agy/create_session`（单步 `CreateConversation` 带 `prompt` + 归档）一返回 `sessionId`，立即在 `ExecutionEngine` 同步回调中毫秒级写入 `session-owners.json`、`member-convs.json`、`panel-sessions.json`（续聊则在调用 `agy/send_turn` 前确保刷新 `member-convs.json` 并将重刷基线）。若建会话失败或返回 `AGY_CREATE_UNKNOWN`，按故障态处理不误记为正常成员。

### 4.3 DSH ACP 请求超时加固与缓存扩容（精准修正）

- **控制 RPC 超时 vs 长回合零请求超时**：
  - `acp-client.mjs` 新增 `request(method, params, { timeoutMs, signal })`：超时仅清除 `#pending` 条目并 reject（`code: "REQUEST_TIMEOUT"` / `"ABORTED"`），延迟包丢弃，**绝不销毁共享 Socket**；
  - **显式超时清单**：
    - `5_000 ms`：`dsh/configure_connection`、`dsh/get_plugin_config`、`dsh/session_status`、`dsh/session_rename`、`session/close`；
    - `20_000 ms`：`initialize`、`session/new`、`session/resume`、`session/set_config_option`；
    - **明确无超时**：`session/prompt`（整轮回合完成才返 Response，完全由 `stallThresholdMs` 看门狗与显式 `session/cancel` 监管）；
  - `dsh-acp.mjs` `#ensureInitializedClient()` 遇 `REQUEST_TIMEOUT` 或 `ABORTED` 立即退出 3 次重试循环并抛错，避免假死连接放大 3 倍卡顿。
- **末轮文本缓存扩容**：`acp-client.mjs` `#handleSessionUpdate` 中 `agent_message_chunk` 拼接缓冲从 `.slice(-400)` 扩大为 **保留完整最近 64 KiB 文本**（超长仅截断保留尾部 64 KiB 并标 `lastTextTruncated: true`），供 `ExecutionEngine` 落盘 `direct-results/` 与生成唤醒摘要。

### 4.4 方向 A `tw-mcp` 重启冷恢复（`reconcileDirectInflightOnStartup`）

`tw-mcp` 启动读取 `~/.team-work/mcp/direct-inflight.json`（与方向 B 的 `reconcileInterruptedOnStartup` 并行互补）：
- 对 `platform === "agy"` 的在途条目：调 `agy/session_status` 对账；若按双条件已结算则直接落盘 `direct-results/`、更新 `panel-sessions.json` 与 `member-convs.json`，批次全结即补发 `agent-batch-settled`；若仍在运行则重新挂载轮询器继续跟踪；
- 对 `platform === "dsh"` 的在途条目：因 MCP 重启已触发连接断开使 DSH 回合中止，调 `dsh/session_status`（如在线）核实后统一标记为 `failed`（`BRIDGE_RESTARTED_DSH_TURN_INTERRUPTED`），更新 `panel-sessions.json` 与移除 `direct-inflight.json` 残余，并通过 `agy-wake.sock` 发送 `agent-batch-settled`（含中断原因提示可通过 `agent-followup` 恢复原会话），杜绝永久 `running` 僵尸条目。

### 4.5 成员防递归守卫（`agy/hooks.json` + `agy/hooks/record-conv.mjs`）

- **Step 1 同步更新 [`agy/hooks.json`](../agy/hooks.json)**：将 `matcher` 从仅匹配 `tw-dispatch` 扩展为同时覆盖 `call_mcp_tool`、`mcp_tool` 及全部 `tw` / `tw-dispatch` / `tw-progress` / `tw-config-open` / `tw-app-*` / `agent-models` / `agent-spawn` / `agent-followup` / `agent-status` 命名形态；
- **Fail-Closed 正向守卫**：
  - 对 `agent-spawn`/`agent-followup`/`tw-dispatch`/`tw-config-open`/`tw-app-*` 及可疑 `tw` 调用，若 `stdin` 解析异常、文件锁超时或 `member-convs.json` 损坏不可解析，一律 **fail-closed 返回 `deny`**（绝不静默放行）；非 TWR 工具依然放行不伤日常使用；
  - 若当前 `conversationId` 命中 `member-convs.json`（不限于 `running`，只要记录未明确清理为外部会话即防成员借旧身份续派；主对话自身绝不入该表）：
    - 拒绝 `agent-spawn`、`agent-followup`、`tw-dispatch`、`tw-config-open`、`tw-app-*`；
    - 对 MCP `tw` 先跳过前置全局参数再读主子命令，**仅白名单放行只读与成员交付命令**：`status`、`run`、`gate`、`help`、`models`、`rules`、`deliver`、`review` 及无 `--set`/`--clear`/`--resolve` 的 `roles`；其余一概拒绝；
- **边界明示**：`PreToolUse` Hook 覆盖的是 **MCP 工具层**；拥有原生终端权限的 AGY 成员若绕过 MCP 直接执行 shell 命令 `tw ...`，不在 MCP Hook 控制域内（受终端工具自身与项目 `.team-work/` 合同/锁约束）。

---

## 5. 模块三：AGY 全局配置中心（MCP App + 受管目录护栏）

### 5.1 持久化位置、Schema 与动态注入接缝

- **主配置文件**：`${PLUGIN_DATA}/config.json`（单测回退 `~/.team-work/mcp/config.json`，`0600` 原子写）：
  - `runtime`：`dshSocketPath`（默认 `""`）、`logDir`（默认 `""` → `~/.team-work/logs`）、`logLevel`（`"off" | "info" | "debug"`，默认 `"info"`）、`stallThresholdMs`（默认 `600000`，区间 `[10000, 3600000]`）；
  - `agyTiers`：`{ junior: [], senior: [...], expert: [...] }`（每项 `{ model, family? }`，绝不允许独立 `effort`）。
- **双端共享配置与写失败语义**：
  - 每次保存先原子写 `${PLUGIN_DATA}/config.json`；成功后再尽力原子同步至 **`~/.team-work/mcp/runtime-settings.json`**（供 `twr-wakeup` Sidecar 读取 `logDir` 与 `logLevel`）；若后者因瞬时 IO 失败，**不回滚主配置**，而是返回带 `warning` 的保存成功并在下次保存或服务启动时自动重同步；
- **`logDir` 受管根目录白名单（防污染任意代码仓库）**：
  - 留空使用 `~/.team-work/logs`；若填入自定义路径，拒绝相对路径与未解析父级不存在路径，经 `realpath` 解析后**必须落在受管根目录白名单内**：`~/.team-work/`、`${PLUGIN_DATA}`、`os.tmpdir()`（支持 `TWR_ALLOWED_LOG_ROOTS` 测试附加白名单），彻底封死写入未登记新业务仓库的可能；
- **动态注入接缝（Step 1 预留、Step 2 接入）**：
  - `ExecutionEngine`、`DshAcpPlatform`（`resolveSocketCandidates`）、`createMcpLogger`（动态读等级与路径，路径切换安全重建流队列）、`twr-wakeup`（Step 2 补齐 `off | info | debug` 过滤并读 `runtime-settings.json`）均通过回调读取运行配置，保存时立即刷新新派发配置，**绝不断开现有 DSH 活跃连接**。

### 5.2 MCP App 协议与权限边界

- `mcp/server.mjs` 在 `initialize` 声明 `capabilities.resources: { listChanged: false }`，仅提供 `uri: "ui://twr/config.html"`（`mimeType: "text/html;profile=mcp-app"`，零外部 CDN，适配 AGY CSP）。
- 工具分布：
  - `tw-config-open`（`_meta.ui.resourceUri: "ui://twr/config.html"`、`_meta["com.google.antigravity/ui"].entrypoints: [{ type: "global", title: "TWR 配置" }]`）；
  - 2 个配置页专用内部工具（声明 **`_meta: { ui: { visibility: ["app"] } }`**，确保单 MCP Server 总工具数保持 `<= 10`）：
    - `tw-app-get-state`：返回当前配置、AGY 可用模型、只读 DSH `tiers` 快照预览；支持可选布尔参数 `refreshAgy: true` 调 `agy/list_models({ force: true })` 强制刷新 AGY 模型列表；
    - `tw-app-save-config`：校验 Schema 与 `logDir` 白名单后原子保存并热生效（**仅写 AGY 配置，不触碰 DSH**）。
- **权限既定边界（依本机个人工作站与官方规范定界）**：
  - 遵循 AGY 官方 `mcp-app-development` 规范，声明 `visibility: ["app"]` 后宿主对模型隐藏工具清单，仅供配置页通过 `app.callServerTool()` 保存；叠加 `logDir` 白名单与成员 Hook 拦截；
  - 若 `tw-mcp` 运行在不支持 `visibility: ["app"]` 隔离的非 AGY 裸 MCP 客户端，提供环境变量开关 `TWR_DISABLE_APP_WRITE_TOOLS=1` 关闭配置写工具退回只读引导手动编辑 `config.json`。

---

## 6. 模块四：Sidecar 当前主会话成员观战面板（右侧 `AUX_PANE`）

- **纯展示与安全分离**：`mcp/panel-projection.mjs` 负责维护 `~/.team-work/mcp/panel-sessions.json`（保留最近 64 条、禁删 `running`、已结算保留以实现“前波 DSH Owner + 当前 AGY Challenger 跨波同屏”），而不可覆盖防串台锁独立由 `session-owners.json` 承载。
- **Sidecar UI 与并发/错误防呆**：
  - `agy/sidecars/twr-wakeup/sidecar.json` 开启 `has_web_ui: true` 与 `ui_config.views: [{ path: "/", entrypoint: "SIDECAR_UI_ENTRYPOINT_AUX_PANE", title: "TWR 成员" }]`；
  - 进程启动动态加载 `sidecar_sdk`：仅 `ERR_MODULE_NOT_FOUND` 时静默降级为纯 Socket 服务，其他异常写入日志但不拖垮 `agy-wake.sock` 与 `agy-rpc.sock`；
  - `GET /api/twr/members?conversationId=<id>&etag=<etag>`：严格按 `leadConversationId === conversationId` 过滤，对 `running` 的 AGY 成员合并实时 `stepCount` 与 `lastActivity`；前端在 `window.sidecar.conversationId` 切换时先清空列表并使用 `AbortController` 作废在途旧请求，防闪烁串台；
  - `GET /api/twr/member-stream?conversationId=<id>&sessionId=<sid>&etag=<etag>`：严格校验证归属后，AGY 成员直接读取本机 `transcript.jsonl`/`transcript_full.jsonl`，DSH 成员读取由 `AcpClient`/`ExecutionEngine` 增量落盘的 `~/.team-work/mcp/streams/<sessionId>.jsonl`（脱敏、2 MiB 上限、LRU 64 份），在面板内统一渲染只读实时观战时间线（下发指令、思考、工具调用与输出、回复正文、实时上下文 Token）并通过 `setTabTitle` 同步标签名，不触发 AGY 原生归档会话窗口打开。

---

## 7. 方向 B（TWR `tw-dispatch`）无缝复用、合并选模与接缝修复

1. **Step 1 一并修复两处既有接缝 Bug**：
   - 修正 [agy/skills/team-work/SKILL.md](../agy/skills/team-work/SKILL.md#L27)：明确普通 `tw decide --decision-id ... --choice <n>` **不附带 `--user-quote`**，仅 `--amend` 返工明确改合同时附带；并补充方向 A 4 工具简明使用引导；
   - 修正 [agy/sidecars/twr-wakeup/index.mjs](../agy/sidecars/twr-wakeup/index.mjs#L125-L135)：当任务状态为 `awaiting-user` 或 `completed` 时，唤醒提示明确告知用户确认决断卡或查收完成结论，不再引导再次 `tw-dispatch`。
2. **Step 3 接入运行时 DSH 优先合并（[mcp/platforms/registry.mjs](../mcp/platforms/registry.mjs)）**：
   - `resolveMergedConfigRecord()` 拉取 DSH `tiers` 与 `configStore.getAgyTiers()`：若 DSH 属于 `DSH_OFFLINE`/`DSH_PLUGIN_UNCONFIGURED`，视 DSH 档位为空继续合并 AGY；**若 DSH 为 `DSH_CONFIG_CORRUPT`，硬报错绝不降级**；
   - 按 **`[...dshPool(tier), ...agyPool(tier)]`** 顺序合并，AGY 固定 `provider: "agy"`（无 `effort`）；若 DSH 侧出现保留名 `provider: "agy"` 立即报 `PROVIDER_NAME_CONFLICT`；
   - **严格对齐 `runtime-v3/dsh-map.mjs` 空档校验**：对双边合并后仍为空的档位，不在投影快照中放入无效 `[]` 触发伪错误，而是省略该档键，交由 `dsh-map.mjs` 按既有规则把使用该档的任务标为 `unresolved`（不影响只用到非空档位的其他角色）；
   - **跨宿主交接限制说明**：因 `runtime-v3/dsh-map.mjs` 零改动，确认卡来源标识仍保留 `dsh-plugin-config`；含 `provider: "agy"` 角色的 TWR 任务在运行与续派期须在 AGY+`tw-mcp` 下完成，若需切回 DSH 原生端接管，须先通过 `tw roles --set` 改回 DSH 模型并重签。
3. **Step 3 绑定层复用 `ExecutionEngine`（[mcp/dispatcher.mjs](../mcp/dispatcher.mjs)）**：
   - 首派与续派均按 `modelRef.provider === "agy" ? "agy" : "dsh"` 交给 `ExecutionEngine`；若 `agy` 模型带独立 `effort`，直接报 `AGY_EFFORT_UNSUPPORTED`；
   - 严格读取 `readTerminalDispatchRecord` 的 `delivery` 字符串与 `promptDigest`，在发 `agy/send_turn` 前再次校验 `sha256 === promptDigest`；
   - `mcp-inflight.json` 向后兼容新增 `platform` 与 `sendState`（`AGY_SEND_UNKNOWN` 时保留条目并挂载轮询对账，不盲重投亦不静默清理；冻结后被拒按原单核对，不承诺单槽静默换模）。

---

## 8. 分期实施路线（Step 1 → Step 2 → Step 3）与契约验收

### Step 1：打通方向 A 纯异构派发 + 基础通道与面板底座
- **已完成前置核验**：P-H1（采用单步 `CreateConversation` 带 `prompt` + 立即归档/毫秒级落盘防递归；续聊走 `agentapi send-message`）、P-H1b（`MAX_AGY_PROMPT_BYTES = 128 * 1024`、`GetConversation` 提取 `metadata.projectId`）。
- **交付模块**：
  - `mcp/platforms/acp-client.mjs` & `dsh-acp.mjs`（短控制 RPC 超时 + `#ensureInitializedClient` 超时不重连死等 + **`session/prompt` 不设请求超时** + 64 KiB 末轮缓存 + `preflight` `requireTwCli` 参数 + DSH 离线/损坏错误码拆分）；
  - `mcp/sidecar-client.mjs`（`~/.team-work/agy-rpc.sock` 短连接 NDJSON 客户端）；
  - `mcp/platforms/agy-conversation.mjs`（`sessionId` 创建/归档/`send_turn`/状态读取、独立 `effort` 拒绝、`AGY_CREATE_UNKNOWN`/`AGY_SEND_UNKNOWN`/`AGY_PROJECT_*` 映射）；
  - `mcp/panel-projection.mjs`（维护 `session-owners.json`、`panel-sessions.json`、`member-convs.json`、`direct-call-bind.json` 与 `direct-results/`）；
  - `mcp/execution-engine.mjs`（公共执行引擎：受控并发启动、双条件 AGY 轮询器、统一 `stallThresholdMs` 看门狗、DSH `owned/resume/busy` 分流、取消不强断、重启 `reconcileDirectInflightOnStartup` 与动态配置回调预留）；
  - `mcp/tools.mjs` & `mcp/server.mjs`（注册方向 A 4 工具 `agent-models`/`agent-spawn`/`agent-followup`/`agent-status`）；
  - `agy/sidecars/twr-wakeup/index.mjs`（开启 `~/.team-work/agy-rpc.sock` + **按 `sessionId` 分桶并发发送** + `agent-batch-settled`/`agent-batch-stalled` 唤醒 + 修复 `awaiting-user`/`completed` 提示）；
  - `agy/hooks.json` & `agy/hooks/record-conv.mjs`（扩展 `matcher` 覆盖 `tw` 与 `agent-*` / `tw-app-*`、写入 `direct-call-bind.json`、成员 Fail-Closed 正向白名单拦截）；
  - `agy/skills/team-work/SKILL.md`（修复普通 `decide` `--user-quote`、补充 4 工具指引）；
  - 同步 `docs/file-inventory.json` 与 `scripts/test-plan.mjs`。
- **Step 1 验收**：L1 单测全绿 + 真机 AGY + DSH Desktop 完成一次混合模型（如 DSH Codex + AGY Claude）并行派发与摘要自动唤醒。

### Step 2：上线 MCP App 全局配置中心（零环境变量配置体验）
- **先核验待证项**：H2（`tw-config-open` `global` 入口、CSP 与 `visibility: ["app"]` 实测行为）。
- **交付模块**：
  - `mcp/config-store.mjs`（`${PLUGIN_DATA}/config.json` Schema 校验、`logDir` 受管白名单校验、双写 `~/.team-work/mcp/runtime-settings.json` 与容错降级）；
  - `mcp/app-ui.mjs` & `mcp/ui/config.html`（单文件 SEP-1865 页面）；
  - `mcp/server.mjs` & `mcp/tools.mjs`（`resources/list`/`read`、`tw-config-open` 与 3 个 `visibility: ["app"]` 工具及非 AGY 降级开关）；
  - `agy/sidecars/twr-wakeup/index.mjs`（读 `runtime-settings.json` 并实现 `off | info | debug` 日志等级过滤）；
  - 收口 `ExecutionEngine`/`dsh-acp`/`logger` 接入 `configStore` 动态回调；同步更新 `docs/file-inventory.json` 与 `scripts/test-plan.mjs`。
- **Step 2 验收**：L1 单测覆盖（配置校验、白名单拦截、坏 JSON 保护、双写部分失败、热生效不断活跃连接）+ AGY 左侧 **TWR 配置** 实机保存并在 `agent-models` 实时生效。

### Step 3：上线 Sidecar 主会话观战面板 + 方向 B 无缝复用 + 完整发布门禁验收
- **交付模块**：
  - `agy/sidecars/twr-wakeup/{sidecar.json, panel.html, panel.js, panel.css}` & `index.mjs`（动态加载 `sidecar_sdk`、`ERR_MODULE_NOT_FOUND` 降级、`AUX_PANE` 面板与 `/api/twr/members` 并发防串台）；
  - `mcp/platforms/registry.mjs` & `mcp/dispatcher.mjs` & `bin/tw-mcp.mjs`（DSH 优先合并选模、`PROVIDER_NAME_CONFLICT`、空档兼容 `dsh-map.mjs`、`tw-dispatch` 全量委托 `ExecutionEngine`、AGY 冻结摘要核验、`AGY_SEND_UNKNOWN` 对账与重启恢复）；
  - 补齐全面负例测试（跨主对话续派拒绝、未知归属拒绝、无 SDK 降级、脱敏、归档失败容错、`session/prompt` 长耗时不被 20s 误杀、AGY 防早判双条件、`reconcileDirectInflightOnStartup`）；
  - 同步 `docs/file-inventory.json`、`scripts/test-plan.mjs`、`docs/runtime-roadmap.md`。
- **Step 3 验收（严格对齐 `AGENTS.md` 测试契约）**：
  - 保持 `package.json.scripts` 5 键契约不变；
  - 执行隔离 `DSH_TEST_HOST` 下的完整 **L1 + L2（`npm run test:e2e`，macOS，零失败零跳过）** 及 **`npm run prepublishOnly`**（联合产品选集 + 普通/污染双 dry-run pack，零符号链接、无 `tests/`/`scripts/`/`evals/` 混入）；
  - 真机验证多主对话并发零串台、TWR 跨波同屏展示及面板内 AGY/DSH 统一只读实时观战时间线。
