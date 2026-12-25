# team-work-runtime

> 面向 **DSH** 与 **Antigravity（AGY）** 的多智能体研发协作插件：先和主控对话敲定需求边界，再自动拆解任务、分配专才模型编码与设计、安排独立审查员和专家把关，全程本地留痕，随时中断、随时恢复。

在 DSH 或 Antigravity 对话里说一句“设计并重构这个模块”或“审查最近三天的改动”，`team-work-runtime` 会在你确认需求边界后，由主控协调员（**Lead**）拆解出互不冲突的任务包（Unit），派发给不同强项的模型专才实施，再交给**没看过编写过程的独立审查员（`reviewer`）与专家（`expert`）**把关挑错。所有任务进度、文件修改范围、审查报告和历史记录都保存在项目 `.team-work/tasks/<taskId>/` 目录下，关掉软件也能原地接着做。

![TWR 协作闭环：动态任务包与 3+1 原生工具](<docs/assets/v4-unit-lifecycle.png>)

## 实测效果与选模核心发现

我们在断网防作弊沙箱中，用 **15 道真实开源项目工程难题**（涵盖修 Bug、多特性开发、架构设计与代码审查，含 3 道跨模块高难系统题）横向测试了 10 组方案（共 150 次实测，**100% 计入主控协调员与所有子会话的真实开销**）。几组最具代表性的对比如下：

| 协作方案与模型组合 | 平均得分 | 题均成本 | 15 题总成本 | 一句话表现 |
| --- | :---: | :---: | :---: | --- |
| **旗舰单模型对照**<br>单个 `claude-opus-5-5` 会话自我审查 3 轮 | **99.5** | \$4.40 | \$65.93 | 质量天花板，但算力成本极高 |
| **无约束自由多 Agent 团队**<br>与下组相同模型池，但不限文件写界、不强制独立审查 | 95.1 | \$0.97 | \$14.53 | 发生并发改坏文件与选模失控，分数更低、成本反高 32.5% |
| **轻量写手分工组合**<br>写手 `deepseek-flash` + 审查 `glm-5.3` + 专家终裁 `gpt-6.1-sol` | **99.3** | **\$0.73** | **\$10.97** | 约 **1/6 成本**逼近旗舰单模型上限，综合性价比最佳 |
| **跨强度主力分工组合**<br>主控/设计/编码 `gpt-6.2-sol@medium` + 审查 `gpt-6.2-sol@high` + 专家终审 `gpt-6.2-sol@xhigh` + 只读探索 `deepseek-flash@high` | **98.1–98.4** | \$0.91 | \$13.65 | 3 道高难系统题均分 **97.3**（全场领先）；15 题中 **14 题一次通过最终专家验收**，余下 1 题遇需求歧义主动暂停请人工拍板 |

> **说明**：上表前 3 组为早期受控流程基线测得，第 4 组为当前版本默认精简流程（无固定阶段门、按需拆包）实测并经两位独立专家逐卷核定分数；完整 10 组明细、计费口径与评分核定过程见 [基准评测完整报告](<docs/workflow-evaluation-report.md>)。

### 三条关键发现（配模型前必看）

1. **模型不是单价越便宜越好，要算含返工在内的总账**：
   - 把审查员从主力档 `glm-5.3` 降级成更便宜的 `deepseek-flash`，表面省了单价，结果因漏检和反复返工，**总花费反而暴涨 28.7%**（均分还从 99.3 掉到 97.2）。
   - 反过来，在跨强度主力组合里，把主控和编码换成更稳的 `gpt-6.2-sol@medium`，虽然单价高于轻量模型，但大幅减少了沟通误解与来回返工，**最终总账（\$13.65）非常接近轻量分工方案**。选模时务必权衡“单价 × 返工轮次”。
2. **多 Agent 必须靠流程约束，光“多开几个窗口自由聊”会更贵更差**：
   - 模型池完全一致时，没有写界隔离和独立审查的自由团队不仅互相覆盖代码，还经常盲目乱调高价模型，导致分数最低、成本反贵 32.5%。
3. **关键节点的独立审查与专家终审能救命**：
   - 当编码者“自己改完自己检查”时容易陷入盲区或误报；把**只读审查**和**最终专家把关**交给独立会话与不同强度/家族模型，才能稳稳拦住缺陷和假阳性误判。

![15 题 × 10 组质量-成本帕累托前沿对比](<docs/assets/article/03-benchmark-matrix.png>)

## 核心能力

- **先讨论对齐，后自动推进**：前期你可以和主控 Lead 自由问答、探索代码、敲定边界，不强迫套重流程；一旦拍板，Lead 就自动拆包推进，只在遇到需求越界、设计矛盾或需要拍板的关键节点打断你。
- **动态任务包（Unit），中途随时调整**：每个任务包通过依赖关系自动排成 `L0 / L1...` 并行层级。运行中发现遗漏或新缺陷时，可以直接新增修复包、调整依赖或重派单个包，不用推倒重来。
- **六工位分工（Stations），按长处配模型**：提供 `scout`（检索）、`architect`（设计）、`builder`（编码）、`reviewer`（审查）、`expert`（专家裁决）和 `default`（兜底）六个清晰角色槽，让便宜快模型干检索、强推理模型做设计与把关、工程模型写代码。
- **文件写界互斥，防并发覆盖**：同时运行的多个写包必须在文件路径上互不重叠（含 macOS 大小写与软链解析校验）；交卷时自动核对实际改动文件，越界改动当场拦回。支持中途撤权停写（`stop`）与核实停写后安全解锁（`unlock`）。
- **独立非作者审查 + 全局专家终审**：系统记录每个包的全部历史作者，**物理禁止“自己审自己”**。提供三种审查方式：`single`（常规单席异构审查）、`expert`（遇分歧或高风险时请专家定调）、`final_expert`（全部任务包就绪后冷启动全局终审）。问题按 `P0 / P1 / P2` 分级，仅唤醒受影响的包原地返修。
- **按路径引用资料，省 Token 不搬运全文**：设计稿、报告和上下文优先通过文件路径和内容摘要（SHA-256）传递，避免在工具调用间来回复制粘贴大段正文。
- **DSH 与 AGY 双平台支持，可跨平台混编**：两套宿主共用同一套核心引擎。DSH 端原生直调（免 MCP）；AGY 端经标准 MCP 接入，既能派发 AGY 原生会话，也能联动本机 DSH 会话，在右侧 **`TWR 成员`** 面板实时查看进度、完成后自动唤醒当前对话。
- **本地全量留痕，中断可恢复**：任务状态原子保存在 `<项目根>/.team-work/tasks/<taskId>/task.json`（含追加式操作日志 `history.jsonl` 和外置报告 `reports/*.md`），重启或断连后可重新对账继续。

---

## 快速开始：DSH 与 AGY 安装配置

你可以单独在 **DSH** 或 **Antigravity（AGY）** 中使用，也可以同时安装两套平台并在同一台机器上混编协作。

### 一、在 DSH（DeepSeek Harness）中安装与配置

要求 DSH 版本 `>=0.3.0-rc.3 <0.4.0-0`（支持以 provider 的 `continuable` 标记声明子代理续聊能力）。

#### 1. 安装插件

- **方式一：从 npm 或 Git 地址安装（CLI Profile，如 `web` / `tui`）**

```bash
# 从 npm 安装（以 web profile 为例）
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
> DSH CLI 将 `desktop` profile 设为 Electron 应用独占管理（直接运行 `dsh plugin --profile desktop` 会被拒绝）。若使用 **DSH Desktop 桌面客户端**，请在应用内 **插件（Plugins）** 页面输入包名 `team-work-runtime`、Git 仓库地址或选择本地生成的 `.tgz` 文件完成安装与升级。

#### 2. 配置 DSH「子智能体」权限（必做）

在开始派单之前，请先打开 DSH 插件设置里的 **「子智能体」** 配置页，确认以下两项：

1. **开启允许的模型列表**：把你准备分配给各工位（`scout` / `architect` / `builder` / `reviewer` / `expert` / `default`）的模型全部加入“允许的子智能体模型”，否则派发时会被宿主拦截。
2. **将允许的递归深度层级设为至少 `2`**：
   - 第 `1` 层：主控 **Lead** 派发设计、编码或审查成员；
   - 第 `2` 层：让正在干活的成员也能按需调用 **`scout`** 做轻量代码检索与调研（如果只设为 `1`，成员将无法委派 `scout`，只能自己把大量源码读进当前上下文）。

#### 3. 配置工位模型（Stations）与快捷点名

前往 **DSH → 插件（Plugins）→ `team-work-runtime`（配置命名空间 `team-work-dsh`）**，为各工位填写模型候选（`provider` 与 `model` 必填，`effort` 与 `family` 可选；同一 Profile 下跨项目共用）。选模时可参考上方[三条关键发现](#三条关键发现配模型前必看)与下方[六工位选模建议](#三六工位选模建议dsh--agy-通用)。

- 日常除了走完整多包协作，也可以在 DSH 输入框直接输入 **`@scout`、`@architect`、`@builder`、`@reviewer` 或 `@expert`** 快捷点名对应工位协助处理单次子任务。

---

### 二、在 Antigravity（AGY）中安装与配置

AGY 通过标准 Stdio MCP Server（`tw-mcp`）、`PreToolUse` 身份守卫、`Stop` 后台任务保护 Hook、内置 Skills 与常驻 `twr-wakeup` Sidecar 面板接入。AGY 侧全栈仅依赖 Node.js `>=18` 内置模块，**无需 `npm install -g` 或全局安装 `tw-mcp`**。详细集成说明见 [AGY 宿主集成指南](<hosts/agy/README.md>)。

#### 1. 一键安装 / 升级

在终端执行一行命令即可拉取源码并安装 AGY 插件（升级时重跑同一命令即可）：

```bash
curl -fsSL https://raw.githubusercontent.com/liyangink/team-work-runtime/main/hosts/agy/install.sh | bash
```

- 默认将仓库 `main` 分支浅克隆到 `~/.team-work/runtime`，在 `~/.gemini/config/plugins/team-work-runtime` 创建 4 处受管软链（`plugin.json`、`hooks.json`、`hooks`、`sidecars`）与 2 处受管实体技能目录拷贝（`skills/team-work`、`skills/agent-dispatch`），并生成指向该目录的自包含 `mcp_config.json`。
- 如需指定自定义仓库地址、分支/标签或目录，可追加参数（也可用环境变量 `TWR_REPO`、`TWR_REF`、`TWR_RUNTIME_DIR`、`TWR_AGY_TARGET` 覆盖）：

```bash
curl -fsSL https://raw.githubusercontent.com/liyangink/team-work-runtime/main/hosts/agy/install.sh | bash -s -- --repo <git-url> --ref <branch|tag> --runtime-dir <dir> --target <dir>
```

> [!TIP]
> **本地源码调试**：在仓库根目录执行 `node hosts/agy/install.mjs`，可直接使用当前开发仓库挂载 AGY 插件（不经过 `~/.team-work/runtime`）。修改技能后需重跑安装脚本同步实体拷贝，再重启 AGY 生效。不要单独复制 `hosts/agy/`，Hook 和 Sidecar 需要从包根解析共享模块。

#### 2. 启用插件并配置工位（支持与 DSH 混编）

1. 在 Antigravity 客户端的 **Plugins / Customizations** 面板启用 `team-work-runtime` 插件。
2. 在对话中调用 `tw-config-open` 打开图形化工位配置面板（配置保存在 `~/.team-work/agy-stations.json`；AGY 侧模型固定 `provider: "agy"`，直接使用带强度后缀的模型 ID，不另传独立 `effort` 字段）。
3. **跨宿主混编（可选）**：若本机同时开启了挂载 `dsh-plugin-acp-socket` 的 DSH Desktop，AGY 端会自动发现本机 DSH ACP Socket 并合并双方花名册；你在 `tw-config-open` 即可对照配置两侧模型，派发出的 AGY 与 DSH 成员都会汇入右侧 **`TWR 成员`** 观战面板，结项后自动唤醒当前对话。

---

### 三、六工位选模建议（DSH & AGY 通用）

| 工位键 | 定位与职责 | 选模建议 |
| --- | --- | --- |
| `scout` | 只读源码检索、资料核查与前置调研 | 高吞吐、低延迟的轻量模型 |
| `architect` | 架构拆分、底层数据结构与疑难排障设计 | 强推演与结构化设计向模型 |
| `builder` | 编码实现、重构、单测与边改边测 | 工具调用稳健、返工率低的工程模型（不一定选最便宜的） |
| `reviewer` | 独立非作者代码/方案审查（`P0/P1/P2` 分级挑错） | **建议配多个不同家族或更高强度模型**以减少漏检与盲区 |
| `expert` | 核心边界冲突、高风险把关或全局终审裁决 | 高推理上限旗舰模型（按需触发） |
| `default` *(可选)* | 未单独配置的普通工位兜底槽 | 均衡通用模型（`reviewer` 与 `expert` 不静默继承兜底，避免审查降档） |

> 💡 **覆盖度提醒**：当 `reviewer` 或 `expert` 未显式配置，或全局去重后的独立模型少于 **3 个** 时，`tw-board` 与配置状态会提示 `station_coverage_weak`，建议补足不同模型或强度梯度以发挥独立交叉审查的作用。

![六工位配置模型与双宿主运行时动态融合](<docs/assets/v4-stations-and-hosts.png>)

### 四、开始第一次协作

直接在 DSH 或 Antigravity 对话中用自然语言描述目标、范围与约束，例如：

> 帮我把 `auth` 和 `billing` 模块改造成幂等 Token 刷新服务；先出设计与改动面清单再并行开发，暂时不要动数据库迁移文件。

主控 **Lead** 会先和你对齐边界，再按任务复杂度自动选择单包直做或拆包并行，只在关键节点或需要你裁决的矛盾处汇报。

---

## 工具全景与协作边界

日常协作围绕 **`3 + 1` 个核心工具**展开，外加自由探索与图形化配置工具（AGY MCP 端总计控制在 **8 个工具**内）：

| 工具组 | 工具名 | 调用方 | 核心职责 |
| --- | --- | --- | --- |
| **协作看板** | `tw-board` | Lead / 观察者 | 只读查询在线模型与合并花名册（支持 `refresh: true` 强刷）、当前项目任务列表、单任务 Markdown 拓扑看板及外置报告分段读取。 |
| **动态拓扑** | `tw-unit` | Lead | `add` / `update` / `finish` / `cancel` 管理任务包与依赖关系，`decide` 用于明示接受风险或止损暂停。 |
| **调度控制** | `tw-dispatch` | Lead | `run`（派发或续派实施）、`review`（`single` / `expert` / `final_expert` 独立审查与复审）、`stop`（撤权停写）、`unlock`（核验停写后解除安全锁）。 |
| **统一交卷** | `tw-submit` | 全部协作成员 | 实施者交付/阻塞回报与审查员结论提交的**唯一出口**；强绑定 `attemptId`，校验改动文件范围，支持传 `reportPath` 或 `reportMarkdown`。 |
| **自由探索** | `agent-dispatch` / `agent-status` | Lead（仅 MCP 端） | 不建正式任务时的轻量异构派发（`spawn` / `followup` / `cancel`）与只读状态查询（与受管任务会话严格隔离）。 |
| **配置中心** | `tw-config-open` / `tw-app-config` | Lead（仅 MCP 端） | 打开 AGY 图形化工位配置面板及读写配置（DSH 侧直接在客户端插件设置页配置）。 |

> **身份防作弊**：DSH 宿主通过会话上下文、AGY 宿主通过 `hosts/agy/hooks/record-conv.mjs`（`PreToolUse` Hook）锁定调用方身份——执行成员不能调用 `tw-unit`、`tw-dispatch` 或配置工具，Lead 也不能代成员调用 `tw-submit`。

---

## 自定义团队规则

插件内置 6 份精简出厂规则，覆盖公共约定与五大执行角色：

- `rules/common/index.md`（公共协作规范）
- `rules/roles/scout.md` / `architect.md` / `builder.md` / `reviewer.md` / `expert.md`

### 三层优先级合并

由 `core/rules-loader.mjs` 在派单时自动装配，遵循**“用户公共层覆盖出厂、项目层追加补充”**：

1. **用户公共层（优先）**：`~/.team-work/rules/<相对路径>`（存在即覆盖包内默认值，空文件亦视为有效覆盖；不存在时自动回退到出厂规则）。
2. **包内出厂层（默认回退）**：`<包根>/rules/<相对路径>`。
3. **项目补充层（追加合并）**：`<项目根>/.team-work/rules/<相对路径>`（若存在则追加到末尾，适合写入项目专属测试命令、代码规范与目录约定）。

> [!IMPORTANT]
> **从早期版本升级的用户注意**：如果你之前在 `~/.team-work/rules/` 自定义过包含旧命令行（如 `tw deliver` / `tw review`）的规则文件，新版本会优先读取个人目录且不会自动删改它；请检查并清理旧规则，避免覆盖当前规则导致成员误找旧命令。

### 将项目规则纳入 Git 版本控制

若 `.gitignore` 原先整目录忽略了 `.team-work/`，可改为以下顺序，仅提交规则目录而继续忽略本地任务档案：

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

Lead：需求与边界清晰，开启任务 auth-billing：
      - 调用 tw-unit 拆分三个包：
        L0: u-auth（writeScope: ["src/auth/"]）
        L0: u-billing（writeScope: ["src/billing/"]）
        L1: u-integrate（dependsOn: ["u-auth", "u-billing"]）
      ① tw-dispatch run 并发派发 L0 的 u-auth 与 u-billing（写界互不重叠，可并行修改）。
      ② 两包交卷后，调用 tw-dispatch review(mode: "single") 发起独立审查：
         - u-auth 通过审查；
         - 审查者报告 u-billing 存在 P1 幂等锁缺失（affectedUnitIds: ["u-billing"]）。
      ③ Lead 保持 u-auth 不动，仅续派 u-billing 原会话定点修复并通过原席复审；
         结案 L0 后自动解锁推进 L1 联调；全部就绪后发起 final_expert 全局终审。

Lead：◀ 向你汇报最终改动范围、审查与终审结论及测试结果，请确认。
```

![动态包 DAG 拓扑、同任务写租约互斥与按包定点返工](<docs/assets/v4-dag-selective-rework.png>)

---

## 工作原理与系统架构

### 上下文物理隔离

编码成员在自己的独立会话里消化几十个文件的阅读、报错堆栈与调试过程；通过 `.team-work/` 落盘产物与简洁交付报告过滤噪音后，审查成员在一个零历史偏见的干净上下文里对照需求直接挑错，避免“自己批改自己作业”的盲区。

![上下文隔离机制示意图](<docs/assets/article/02-context-isolation.png>)

### 四条设计原则

1. **目录即唯一真相源**：不维护容易失步的平行内存状态。所有任务状态、依赖、租约与交付记录全部原子写入 `<项目根>/.team-work/tasks/<taskId>/task.json`（辅以 `history.jsonl` 和 `reports/*.md`），跨进程文件锁保证并发安全。
2. **底线硬拦截，其余透明告警**：只死守三条底线——**文件写界互斥与越界拒收**、**非作者强制隔离**、**依赖无环校验**；文档漂移、审查过期、返工偏高等信号以软告警高亮展示，交由 Lead 与你判断。
3. **一套核心控制面**：全部业务逻辑集中在 `runtime/` 与 `transport/`，DSH 插件与 MCP Server 都是极薄的宿主适配层，保证两端行为一致。
4. **参数极简，工具即门禁**：成员交卷与审查共用 `tw-submit`，会话与轮次身份由宿主自动绑定；校验在工具调用内同步完成，出错立即返回明确原因。

### 系统架构与目录职责

![team-work-runtime 全景架构：统一核心与双宿主适配层](<docs/assets/v4-architecture-overview.png>)

```text
core/                 # 通用底层原语：原子写/文件锁 (fs-atomic)、路径与软链防护 (path-guard)、摘要 (digest)、三层规则合并 (rules-loader)
runtime/              # 唯一控制面引擎：3+1 工具逻辑 (tools)、任务存储 (store)、DAG 拓扑 (dag)、写租约互斥 (leases)、看板投影 (board)
transport/            # 跨宿主执行抽象：调度与合模 (orchestrator)、DSH 同进程 (dsh-local)、DSH 跨进程 (dsh-acp)、AGY 会话 (agy-conv)
hosts/dsh/            # DSH 原生插件适配层（零 MCP 耦合）与 Web 端配置/徽标组件 (client/badge.js)
hosts/mcp/            # 通用 Stdio MCP Server（8 个工具）与配置面板 UI，通过 hostAdapter 注入宿主差异
hosts/agy/            # AGY Hooks（PreToolUse / Stop）、Sidecar 面板、agent-dispatch 技能与安装脚本
skills/team-work/     # DSH 与 AGY 共用的主协作 Skill（唯一权威源）
rules/                # 6 份出厂工位规则库
bin/tw-mcp.mjs        # 可执行入口（--host agy 启用 AGY 适配器）
```

---

## 开发验证

按变更影响范围分层执行自动化测试：

| 命令 | 验证范围与环境要求 |
| --- | --- |
| `npm test` | **L1 单元与契约测试**：覆盖 `core/`、`runtime/`、`transport/`、`hosts/` 与仓库结构契约（10 个文件，无需外部宿主）。 |
| `DSH_TEST_HOST=<@deepseek-ai/dsh路径> npm run test:e2e` | **L2 真实隔离宿主与安装 E2E**：须在 **macOS（Darwin）** 下通过 `sandbox-exec` 断网隔离运行，真实挂载 `@deepseek-ai/dsh` 验证工具与子代理流程，并构建独立临时安装副本验证 `tw-mcp` 与 Hooks 子进程。 |
| `DSH_TEST_HOST=<@deepseek-ai/dsh路径> npm run prepublishOnly` | **发布联合验收**：单次联合运行全部 L1＋L2（12 个测试文件），并对 `npm pack --dry-run` 做精确文件清单校验与污染包拒收测试（零跳过、零 `.tgz` 残留）。 |

## 延伸阅读

- 📊 [基准评测完整报告（15 题 × 10 组数据明细与专家逐卷核定）](<docs/workflow-evaluation-report.md>) —— 查看所有实验组的完整分数、费用账单、模型配置与误杀/纠正分析。
- 📐 [架构设计与控制面规范](<docs/twr-v4-architecture-design.md>) —— 详细阐述三层职责拆分、任务包状态机、按路径引用机制与双宿主协议。
- 🔌 [AGY 宿主集成指南](<hosts/agy/README.md>) —— 说明 AGY 侧 MCP、Hook、Sidecar 面板与配置存储约定。
- 📖 [《1/6 成本追平顶尖模型：多Agent协作引擎开发实战》](<docs/twr-architecture-and-benchmark.md>) —— 分享从自由群聊踩坑到多智能体协作引擎演进背后的设计思考与取舍。
- 📜 [仓库开发契约](<AGENTS.md>) —— 跨平台开发约束、脱敏要求与分层测试规范。
