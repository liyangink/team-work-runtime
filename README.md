# team-work-runtime

> DSH 与 Antigravity（AGY）跨平台多智能体协作 Harness（v4）：先讨论定边界，再按动态包静音自治推进；工位选模、非作者独立审查与全局专家终审、本地 `task.json` 全程留痕、随时中断恢复。

在 DSH 或 Antigravity 对话里说一句“设计并重构这个模块”或“审查最近三天的改动”，`team-work` 会在你拍板需求边界后，由旗舰主控 **Lead** 自动拆解动态工作包（Unit），调度高性价比工程模型专才实施，再交给干净上下文中的异构审查者（`reviewer`）与专家（`expert`）把关挑刺；所有任务状态、写界租约与交付快照全部落在项目 `.team-work/tasks/<taskId>/` 目录，随时中断、随时原地恢复。

![TWR v4 极简协作闭环：动态包与原生 3+1 工具](<docs/assets/v4-unit-lifecycle.png>)

## 基准测评表现

在物理断网防作弊沙箱中，基于 15 道真实开源工程难题 × 9 个实验组（共 135 次实测，含主控 Lead 全部协调开销），**TWR 标准组（轻量写手 + 主力审查 + 专家单波终裁）**仅以 **\$0.73/题** 的成本斩获 **99.3 分**，逼近 \$4.40/题 的旗舰单模型天花板（99.5 分）；而在模型池完全一致的情况下，不加门禁的自由协作团队（`Free-Team`）仅得 95.1 分、成本反高 32.5%，审查降档则会因漏检返工使总花费反增 28.7%。

v4 在保留上述“**工位分工 + 上下文隔离 + 非作者审查**”核心红利的基础上，彻底移除了 v3 中冗余的固定阶段门、波次机和 CLI 状态搬运，让 Lead 把算力集中在架构拆包与关键把关上。

![15 题 × 9 组全矩阵质量-成本帕累托前沿对比](<docs/assets/article/03-benchmark-matrix.png>)

## 功能特性

- 🎯 **先讨论对齐，后静音自治**：前期与 Lead 一问一答自由探索、确定需求与边界，不强迫走重流程；一旦拍板即进入静音自治推进，仅在需求显著超界、撞上设计矛盾或关键里程碑时主动请你拍板。
- 🧩 **动态包（Unit）DAG 编排，原地增删改**：取消刚性“波次”与固定多阶段链。每个包依 `dependsOn` 自动形成 `L0 / L1...` 并行拓扑层级，运行途中随时可以新增修复包、调整依赖、局部重派或提前 `finish`/`cancel`，无需推倒重开。
- ⚖️ **六工位异构专才（Stations）**：废弃旧三档 `tiers`，改用 `scout / architect / builder / reviewer / expert / default` 六个清晰工位——让会说人话的旗舰模型坐镇 Lead 对话拆包，把只读检索、结构设计、繁重编码、多视角挑刺与关键终裁派给最适配的异构模型。
- 🛡️ **同任务写界互斥与可确认越界拒收**：同任务内所有写包通过 `writeLeases` 校验物理路径（含 macOS 大小写与软链解析）独占并行；`tw-submit` 强核 `changedFiles` 白名单，越界交付当场拦回。支持 `stop` 撤权并置 `retired_unsafe` 安全锁，核实停写后经 `unlock` 解锁恢复。
- 👥 **非作者物理隔离与三语义审查**：系统持久化追踪每个包的 `authorSessionIds` 与 `authorModels`，硬性拦截任何历史作者自审；提供 `single / expert / final_expert` 三语义审查（默认单席异构 `single` 避开作者模型家族、局部 `expert` 定调/裁决、全包结案后冷视角 `final_expert` 全局终审，并保留特定场景显式多席并发能力），独立标出 `P0 / P1 / P2` 分级缺陷，按 `affectedUnitIds` 仅唤醒受影响包原地返修。
- 🪶 **内容双向零搬运**：输入通过 `contextFiles` 按路径引用与字节摘要（`contextDigest`）追踪漂移，不再跨工具反复拷贝整份方案正文；成员已落盘项目文件时，`tw-submit` 直接传 `reportPath` 校验证据摘要，只读报告传 `reportMarkdown` 外置落盘，省掉二次序列化开销。
- 🔗 **DSH 原生 + AGY 跨平台混编**：全仓仅一套通用引擎 `runtime/ + transport/ + core/`。DSH 端同进程原生直调（零 MCP）；AGY 端经标准 Stdio `tw-mcp` 挂载 8 个精简工具，既可派发 AGY 原生会话，也可联动本机 DSH（ACP）并在右侧 `TWR 成员` 面板实时观战、结项自动唤醒原对话。
- 💤 **全量本地留痕，冷重启可对账**：所有任务态原子提交至 `<项目根>/.team-work/tasks/<taskId>/task.json`，附纯追加审计流 `history.jsonl` 与外置长文 `reports/*.md`；进程中断或重启后，`tw-board` 与冷对账逻辑自动核验在途会话并保护现场。

---

## 快速开始：DSH 与 AGY 双平台安装引导

你可以单独在 **DSH** 或 **Antigravity（AGY）** 中安装使用，也可以同时安装两套宿主并在同一台机器上异构混编。

### 一、平台 A：DSH（DeepSeek Harness）安装与配置

要求 DSH 版本 `>=0.3.0-rc.3 <0.4.0-0`（1.2.1 起对齐 0.3.x 契约：子代理续聊能力改以 provider 的 `continuable` 标记声明；已于 `0.3.0-rc.3` 真实宿主完成端到端核验，详见 Roadmap 当次记录）。

#### 1. 安装插件

- **方式一：从安装包名或 Git 地址安装（CLI Profile，如 `web` / `tui`）**

```bash
# 从 npm 注册表安装（以 web profile 为例）
dsh plugin --profile web add team-work-runtime

# 或从 Git 仓库直接安装
dsh plugin --profile web add https://github.com/liyangink/team-work-runtime.git
```

- **方式二：本地打包 `.tgz` 安装（适合源码调试或离线环境）**

```bash
# 1. 在仓库根目录打包出 team-work-runtime-<版本>.tgz
npm pack --ignore-scripts

# 2. 安装到指定的 CLI profile（例如 web）
dsh plugin --profile web add ./team-work-runtime-<版本>.tgz
```

> [!NOTE]
> 在 DSH `0.2.x` 中，CLI 命令明确将 `desktop` profile 设为 Electron 应用独占管理（`dsh plugin --profile desktop` 会被直接拦截）。若使用 **DSH Desktop 桌面客户端**，请在应用内 **插件（Plugins）** 页面输入包名 `team-work-runtime`、Git 仓库地址或选择本地打包生成的 `.tgz` 文件完成安装与升级。

#### 2. 配置工位模型（Stations）与快捷点名

安装后前往 **DSH → 插件（Plugins）→ `team-work-runtime`（配置命名空间 `team-work-dsh`）**，为工位配置模型候选（`provider` 与 `model` 必填，`effort` 与 `family` 可选；同一 Profile 下跨项目共用）。

- 日常除了走完整多包协作，也可以在 DSH 输入框直接输入 **`@scout`、`@architect`、`@builder`、`@reviewer` 或 `@expert`** 快捷点名对应工位协助处理单次子任务。

---

### 二、平台 B：Antigravity（AGY）安装与配置

AGY 通过标准 Stdio MCP Server（`tw-mcp`）、PreToolUse 防递归 Hook、内置 Skills 与常驻 `twr-wakeup` Sidecar 观战/唤醒面板接入 v4 运行时。AGY 侧全栈仅依赖 Node.js `>=18` 内置模块，**无需 `npm install -g` 或全局 `tw-mcp`**。详细集成契约见 [AGY 宿主集成指南](<hosts/agy/README.md>)。

#### 1. 一步安装 / 升级（AGY 专用）

在终端执行一行命令即可同步 Git 源码并安装 AGY 插件（日后升级重跑同一命令即可）：

```bash
curl -fsSL https://raw.githubusercontent.com/liyangink/team-work-runtime/main/hosts/agy/install.sh | bash
```

- 默认将仓库 `main` 分支浅克隆到 `~/.team-work/runtime`，在 `~/.gemini/config/plugins/team-work-runtime` 创建 4 处受管软链（`plugin.json`、`hooks.json`、`hooks`、`sidecars`）和 2 处受管实体技能目录拷贝（`skills/team-work`、`skills/agent-dispatch`），并生成指向该运行时目录的自包含 `mcp_config.json`。
- 如需指定自定义镜像源、分支/标签或目录，可追加参数（可用环境变量 `TWR_REPO`、`TWR_REF`、`TWR_RUNTIME_DIR`、`TWR_AGY_TARGET` 覆盖）：

```bash
curl -fsSL https://raw.githubusercontent.com/liyangink/team-work-runtime/main/hosts/agy/install.sh | bash -s -- --repo <git-url> --ref <branch|tag> --runtime-dir <dir> --target <dir>
```

> [!TIP]
> **本地源码开发调试**：在仓库根目录执行 `node hosts/agy/install.mjs`，可直接使用当前开发仓库安装 AGY 插件（不经过 `~/.team-work/runtime`）。修改技能后需重跑安装同步实体文件，再重启 AGY。不要单独复制 `hosts/agy/`：Hook 和 Sidecar 需要从原包根解析共享模块。

#### 2. 启用插件与配置 AGY 工位（支持与 DSH 混编）

1. 在 Antigravity 客户端的 **Plugins / Customizations** 面板启用 `team-work-runtime` 插件（包含 `mcp_config.json`、`hooks.json` 与 `twr-wakeup` Sidecar）。
2. 在对话中调用 `tw-config-open` 打开图形化配置面板（配置原子保存在 `~/.team-work/agy-stations.json`，AGY 侧模型固定 `provider: "agy"` 且不携带独立 `effort` 字段）。
3. **跨宿主混编（可选）**：若本机同时开启了挂载 `dsh-plugin-acp-socket` 的 DSH Desktop，AGY 端调度器会自动发现本机 DSH ACP Socket 并动态合并双方花名册；你在左侧 `tw-config-open` 即可同时对照两侧工位与模型，派发出的 AGY 与 DSH 成员均会汇入右侧 **`TWR 成员`** Sidecar 观战面板，并在结项时主动唤醒当前对话。

---

### 三、六工位选模建议（DSH & AGY 通用）

| 工位键 | 定位与职责 | 选模建议 |
| --- | --- | --- |
| `scout` | 只读源码检索、资料核查与前置调研 | 高吞吐、低延迟的轻量模型 |
| `architect` | 架构拆分、底层数据结构与疑难排障设计 | 强推演与结构化设计向模型 |
| `builder` | 编码实现、重构、单测与边改边测 | 工具调用稳健、代码执行力强的工程模型 |
| `reviewer` | 非作者代码/方案审查（`P0/P1/P2` 分级挑错） | **建议配多个不同家族模型**以实现真正交叉视角 |
| `expert` | 核心边界冲突或审查分歧时的门前定音裁决 | 高推理上限旗舰模型（按需触发） |
| `default` *(可选)* | 未单独配置的普通工位显式兜底槽 | 均衡通用模型（未配且缺失时显式报 `MODEL_UNRESOLVED`） |

> 💡 **覆盖度提醒**：当 `reviewer` 或 `expert` 未显式配置，或全局去重后的独立模型少于 **3 个** 时，`tw-board` 与配置状态会发出 `station_coverage_weak` 软提醒，建议补足不同模型家族以充分发挥交叉审查与纠偏威力。

![v4 六工位配置模型与双宿主运行时动态融合](<docs/assets/v4-stations-and-hosts.png>)

### 四、开始你的第一次协作

直接在 DSH 或 Antigravity 会话中用自然语言说明目标、范围与约束，例如：

> 帮我把 `auth` 和 `billing` 模块改造成幂等 Token 刷新服务；先出设计与改动面清单再并行开发，暂时不要动数据库迁移文件。

主控 **Lead** 会先与你对齐边界，然后主动拆包、调度工位、交叉挑错并只把关键结果或真正需要拍板的矛盾呈现在你面前。

---

## 工具全景与协作边界

v4 彻底废除了复杂的旧 `tw` CLI 命令行控制面，所有核心能力收敛为面向 LLM 友好的 **`3 + 1` 原生协作工具**，外加自由探索与配置面板（AGY MCP 总计严格控制在 **8 个工具**内）：

| 工具组 | 工具名 | 调用方 | 核心职责 |
| --- | --- | --- | --- |
| **协作看板** | `tw-board` | Lead / 观察者 | 只读查询在线模型与合并花名册（含软告警，支持 `refresh: true` 强刷）、当前项目任务列表、单任务 GFM Markdown 拓扑看板及外置报告分段读取（顺带返回任务状态摘要，不修改任务态）。 |
| **动态拓扑** | `tw-unit` | Lead | `add` / `update` / `finish` / `cancel` 管理动态包与 `dependsOn`（硬检无环、批量返回增量视图、仅结案与作废推进终态）。 |
| **调度控制** | `tw-dispatch` | Lead | `run`（支持 `inlineUnit` 一步建包起跑、`followupToSessionId` 原会话续派及 `modelOverride`）、`review`（`single \| expert \| final_expert` 三语义隔离审查，默认单席异构且支持特定场景显式多席与原席复审续派）、`stop`（撤权置 `retired_unsafe`）、`unlock`（核验停写后解锁）。 |
| **统一交卷** | `tw-submit` | 全部协作成员 | Owner 交付或阻塞回报、Reviewer/Expert 审查结论的**唯一交卷出口**；强绑定 `attemptId`，校验 `writeScope` 与 `changedFiles`，支持 `reportPath \| reportMarkdown` 零搬运。 |
| **自由探索** | `agent-dispatch` / `agent-status` | Lead（仅 MCP 端） | 不建 TWR 任务的轻量异构派发控制（`spawn` 支持顶层扁平单任务与批量 `tasks`、`followup` 追问、`cancel` 取消）与纯只读状态/结果查询（`status` / `result`；严格隔离禁止操作已受 `tw-dispatch` 托管的 `managed` 会话）。 |
| **配置中心** | `tw-config-open` / `tw-app-config` | Lead（仅 MCP 端） | 打开 AGY 图形化工位配置 App（SEP-1865）及底层状态读写（DSH 侧直接在客户端插件设置页编辑，不额外占用工具槽位）。 |

> **身份防作弊**：DSH 宿主通过 `exec.agent` 与 `parentSession`、AGY 宿主通过 `hosts/agy/hooks/record-conv.mjs` PreToolUse 守卫物理锁定调用方身份——成员会话被严格禁止调用 `tw-unit`、`tw-dispatch` 与全局配置工具，Lead 也不代理成员调用 `tw-submit`。

---

## 自定义团队规则

v4 内置 6 份精简出厂规则，覆盖公共约定与五大执行角色：

- `rules/common/index.md`（公共基础协作规范）
- `rules/roles/scout.md` / `architect.md` / `builder.md` / `reviewer.md` / `expert.md`

### 三层优先级合并机制

由 `core/rules-loader.mjs` 统一装配并注入派单上下文，**遵循“用户公共层覆盖出厂、项目层追加补充”**：

1. **用户公共层（优先）**：`~/.team-work/rules/<相对路径>`（存在即覆盖包内出厂默认值；**空文件亦视为有效覆盖**；缺失时自动回退至包内 `rules/` 出厂文件）。
2. **包内出厂层（默认回退）**：`<包根>/rules/<相对路径>`。
3. **项目补充层（追加合并）**：`<项目根>/.team-work/rules/<相对路径>`（若存在，自动追加到有效正文末尾，方便沉淀项目专属编译命令、代码红线与目录约定）。

> [!IMPORTANT]
> **从 v3 升级的用户注意**：如果你过去在 `~/.team-work/rules/` 自定义并保存过含旧 `tw deliver` / `tw review` 命令指引的旧规则文件，v4 不会自动删除你的个人目录且会优先读取 `~/.team-work/rules/`，请检查并清理旧版自定义规则，以免覆盖 v4 新出厂规则导致成员误找旧 CLI。

### 将项目规则纳入 Git 版本控制

若 `.gitignore` 原先整目录忽略了 `.team-work/`，可改为以下顺序，仅放行规则子树而继续保护本地任务档案：

```gitignore
.team-work/
!/.team-work/
/.team-work/*
!/.team-work/rules/
```

---

## 使用示例：多包并行与定点返工

```text
你：帮我把 auth 和 billing 模块改造成幂等服务并补全联调，暂时不要动数据库迁移。

Lead：需求与边界清晰，开启任务 auth-billing-v4：
      - 调用 tw-unit 拆分三个包：
        L0: u-auth（writeScope: ["src/auth/"]）
        L0: u-billing（writeScope: ["src/billing/"]）
        L1: u-integrate（dependsOn: ["u-auth", "u-billing"]）
      ① tw-dispatch run 并发派发 L0 的 u-auth 与 u-billing（物理写租约互斥并行）。
      ② 两包交卷后，调用 tw-dispatch review(mode: "single") 派发默认单席异构审查（特定场景可按需显式多席）：
         - u-auth 通过独立审查；
         - 审查者报告 u-billing 存在 P1 幂等锁缺失（affectedUnitIds: ["u-billing"]）。
      ③ Lead 保持 u-auth 冻结不重跑，仅对 u-billing 续派原会话定点修复并通过原席复审，
         再调用 tw-unit finish 结案 L0、自动解锁推进 L1 联调；全部包 done 后冷启动 final_expert 全局终审。

Lead：◀ 向你汇报最终改动范围、独立审查与终审闭环及单测结果，请确认。
```

![动态包 DAG 拓扑、同任务写租约互斥与按包定点返工](<docs/assets/v4-dag-selective-rework.png>)

---

## 工作原理与系统架构

### 上下文物理隔离墙

写手成员在自己的执行会话中独自消化数十个文件的源码翻查、失败报错堆栈与编译试错噪音；经 `.team-work/` 本地存储与简洁交付物边界过滤后，审查成员在一个零历史偏见的干净上下文里对照设计与需求直接挑错，避免“自己批改自己作业”的盲区。

![脏活隔离与上下文纯洁性机制](<docs/assets/article/02-context-isolation.png>)

### 四条核心工程信念

1. **目录即唯一真相源**：不维护平行内存状态或冗余缓存视图。任务的一切状态、拓扑、租约与交付历史全部原子写入 `<项目根>/.team-work/tasks/<taskId>/task.json`（辅以 `history.jsonl` 与 `reports/*.md`），跨进程文件锁保护并发安全。
2. **硬拦截做减法，软告警全透明**：Runtime 仅死守不可退让的三条底线——**同任务写界互斥与越界拒收**、**非作者强制隔离**、**DAG 无环校验**；像 `doc_drifted`、`review_stale`、`unreviewed_done`、`open_critical_findings`、`rework_high` 等信号不卡死流程，只在看板实时高亮并透传给人与 Lead 决定。
3. **单一控制面，拒绝双套逻辑**：整个仓库只有一份 `runtime/tools.mjs` 与 `transport/orchestrator.mjs`。DSH 插件与 MCP Server 只作极薄的宿主胶水与协议翻译层，两条通道行为严格等价。
4. **参数极简，工具即门禁**：不再让模型记十几个命令和繁琐 ID 拼装。成员交卷与审查共用同一接口 `tw-submit`，会话与 `attemptId` 由宿主自动绑定；工具调用内同步完成全部物理校验，拒绝时立即给出可修复错误码。

### 系统架构全景

![team-work-runtime v4 全景架构：唯一通用核心与双薄宿主壳](<docs/assets/v4-architecture-overview.png>)

核心目录结构职责一览：

```text
core/                 # 零业务通用原语：原子写/进程锁 (fs-atomic)、inode 路径防护 (path-guard)、双口径摘要 (digest)、三层规则合并 (rules-loader)
runtime/              # 唯一控制面引擎：3+1 工具逻辑 (tools)、包态存储 (store)、DAG 拓扑 (dag)、写租约互斥 (leases)、看板投影 (board)
transport/            # 跨宿主执行抽象：调度与合模 (orchestrator)、DSH 同进程 (dsh-local)、DSH 跨进程 (dsh-acp)、AGY 会话 (agy-conv)
hosts/dsh/            # DSH 原生插件壳（零 MCP 耦合）与 Web 端配置/徽标组件 (client/badge.js)
hosts/mcp/            # 通用 Stdio MCP Server（8 个工具）与 SEP-1865 配置面板，通过 hostAdapter 注入宿主差异
hosts/agy/            # AGY Hook、Sidecar、专属 agent-dispatch Skill、install.mjs 和 mcp-adapter.mjs
skills/team-work/     # DSH 与 AGY 共用的主 Skill 唯一源码
rules/                # 6 份 v4 出厂工位规则库
bin/tw-mcp.mjs        # 全局唯一可执行入口（可用 --host agy 装配 AGY 适配器）
```

---

## 开发验证

按变更影响范围分层执行机械验证（L1 与 macOS 隔离 L2/发布验收）：

| 命令 | 验证范围与环境要求 |
| --- | --- |
| `npm test` | **L1 单元与合约契约测试**：覆盖 `core/`、`runtime/`、`transport/`、`hosts/` 与仓库结构契约（10 个文件，无需外部宿主即可运行）。 |
| `DSH_TEST_HOST=<@deepseek-ai/dsh路径> npm run test:e2e` | **L2 真实隔离宿主与安装 E2E**：必须在 **macOS（Darwin）** 下通过 `sandbox-exec` 拒外网隔离运行，真实挂载 `@deepseek-ai/dsh` 校验 4 工具与子代理流程，并构建独立临时安装副本验证 `tw-mcp` 与 `hooks.json` 子进程。 |
| `DSH_TEST_HOST=<@deepseek-ai/dsh路径> npm run prepublishOnly` | **Release 联合验收与打包守卫**：单次联合运行全部 L1＋L2（12 个测试文件），并对 `npm pack --dry-run` 开展精确逐项文件与摘要核验及污染包拒收测试（零跳过、零 `.tgz` 残留）。 |

## 延伸阅读

- 📐 [team-work-runtime v4 架构设计与控制面规范](<docs/twr-v4-architecture-design.md>) —— 详细阐述 v4 三层职责拆分、动态包状态机、双向零搬运机制与双宿主配置协议。
- 🔌 [AGY 宿主集成指南](<hosts/agy/README.md>) —— 说明 AGY 侧 MCP、Hook、Sidecar 观战面板与配置存储约定。
- 📖 [《1/6 成本追平顶尖模型：多Agent协作引擎开发实战》](<docs/twr-architecture-and-benchmark.md>) —— 分享从自由群聊踩坑到多智能体协作引擎演进与 135 次基准实测背后的设计思考与取舍。
- 📜 [仓库开发契约](<AGENTS.md>) —— 跨平台开发与修改仓库的架构约束、脱敏要求与分层测试契约。
