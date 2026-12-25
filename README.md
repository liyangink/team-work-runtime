<div align="center">

# team-work-runtime

**让多模型像资深工程团队一样协作——锁死文件写界 · 隔离试错噪音 · 强制非作者审查**

[![Platforms](https://img.shields.io/badge/Platforms-DSH_%7C_Antigravity-2563eb)](#快速开始)
[![Core Tools](https://img.shields.io/badge/Core_Tools-3_%2B_1-059669)](#核心机制)
[![Runtime Deps](https://img.shields.io/badge/Runtime_Deps-0-0f172a)](#核心机制)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-334155)](#快速开始)
[![License](https://img.shields.io/badge/License-Apache_2.0-64748b)](<LICENSE>)

[**解决痛点**](#解决什么痛点) · [**基准实测**](#基准实测) · [**30 秒快速开始**](#快速开始) · [**六工位选模**](#六工位选模) · [**核心机制**](#核心机制) · [**完整评测报告**](<docs/workflow-evaluation-report.md>)

</div>

![team-work-runtime 协作闭环与实测表现](<docs/assets/v4-unit-lifecycle.png>)

## 解决什么痛点

| AI 编程与多 Agent 常见痛点 | `team-work-runtime` 破局方式 |
| :--- | :--- |
| **单模型不可能三角**：好聊、能写、便宜难以兼得 | **六工位跨模型互补**：各司其职按长处选模，**1/5 成本拿顶尖旗舰体验** |
| **并发改坏代码**：多 Agent 同时写同一文件互相覆盖 | **物理写租约独占**：并行写包路径严格互斥，越界交卷当场拦回 |
| **自己审不出自己的坑**：思维定势漏检，或对好代码瞎改 | **强制非作者审查**：硬禁作者自审，异构干净会话挑刺 + 专家防误报 |
| **上下文塞满施工垃圾**：翻文件与报错刷屏，一错全盘重跑 | **脏活隔离 & 定点返工**：试错锁在子会话，好包冻结仅返修故障包 |
| **要么乱跑、要么卡人**：自由群聊失控，重工作流步步审批 | **先对齐后静音自治**：拍板后零冗余卡点，仅高危隐患自动熔断请示 |
| **压缩失忆、换会话断档**：状态靠上下文，压缩或换会话难续接 | **本地目录即状态**：进度与报告落盘 `.team-work/`，跨会话无缝续接 |

---

## 基准实测

15 道真实开源项目难题（Django / Astropy / Axios / React Hook Form / Jinja2 等）× 10 组方案，**断网防作弊沙箱 + 100% 计入主控与全部子会话真实账单**：

![15 题 × 10 组质量-成本帕累托前沿对比](<docs/assets/article/03-benchmark-matrix.png>)

| 方案配置 | 15 题均分 | 题均成本 | 总成本 | 架构取向与实测表现 |
| :--- | :---: | :---: | :---: | :--- |
| **Opus-5.5 单模型**（3 轮自审） | **99.5** | \$4.40 | \$65.93 | 单模型质量天花板，算力成本极高 |
| **TWR 帕累托甜点组**（v3 强约束：`Flash + GLM-5.3 + Sol`） | **99.3** | **\$0.73** | **\$10.97** | **重 Harness 阶段锁**：单任务理论性价比极值，但流程重、卡点多 |
| **TWR 轻底座推荐组**（v4 当前架构：`GPT-6.2-Sol` 分强度 + `Flash` 检索） | **98.4** | **\$0.91** | **\$13.65** | **轻 Harness 高自由度**：体感丝滑无卡点；架构竞态 **98.4 并列第 1**，审查 **100 满分**，超难题 **97.3**（反超帕累托甜点组的 96.7） |
| **Free-Team**（同模型池自由并发，无写锁与门禁） | 95.1 | \$0.97 | \$14.53 | 并发覆写源文件 + 乱调高价模型，更贵反而更差 |
| **GPT-6.1-Sol 单模型**（3 轮自审） | 94.4 | \$1.92 | \$28.75 | 花费超 2 倍，无缺陷代码审查因过度挑刺误报丢分 |

> [!TIP]
> **范式演进与选模避坑（切勿照搬 `Flash + GLM` 跑当前 v4 轻底座）**
> - **两种设计取舍**：评测核心在于验证“写锁互斥 + 上下文隔离 + 非作者审查”范式的有效性。前代 **v3** 用重度流程锁死轻量模型跑出封闭单题极值，但交互生硬；当前 **v4** 转向**轻 Harness 基座 + 动态拓扑**，把自由度还给模型，日常协作流畅灵活、无流程卡点。
> - **模型不是单价越便宜越好（总成本 ≈ 单价 × 返工轮次）**：在 v4 高自由度底座下，若仍用廉价轻量模型当主控或主力写手，会因频繁返工导致总账单飙升、得分下滑。实测将主控从轻量模型升为甜点主力 **`gpt-6.2-sol`** 后，打回返工减少 **26.3%**，均分 **95.7 → 98.4**，总花费反而从 **\$13.82 降至 \$13.65**（审查盲目降档同样会使总账反涨 **28.7%**）。**推荐主控 `Lead` 选用沟通统筹极佳的 `Gemini Hydrogen / Neon`，主力研发与审查用 `gpt-6.2-sol`，专家终裁优选 `gpt-6.3-astra`（甜点备选 `gpt-6.2-sol@xhigh`），轻量 `Flash` 仅用于 `scout` 只读检索。**

---

## 快速开始

支持在 **Antigravity（AGY）** 或 **DSH** 中单独使用，也可同机双端混编。

### Antigravity（AGY）

**1. 一键安装 / 升级**（仅依赖 Node.js `>=18`，无需 `npm install -g`）：

```bash
curl -fsSL https://raw.githubusercontent.com/liyangink/team-work-runtime/main/hosts/agy/install.sh | bash
```

**2. 启用与图形化配模**：
1. 重启 Antigravity，在 **Plugins** 面板启用 `team-work-runtime`。
2. 点击客户端**左侧边栏 `TWR 配置`**，在图形界面为被派发的专才工位选择模型（主控 `Lead` 直接在当前对话窗口选模；工位配置保存在 `~/.team-work/agy-stations.json`）。
3. 运行任务时可在**右侧面板 `TWR 成员`** 实时观战；若本机同时开启挂载 `dsh-plugin-acp-socket` 的 DSH Desktop，会自动合并双端模型花名册并在结项时唤醒对话。

### DSH（DeepSeek Harness `>=0.3.0-rc.3 <0.4.0-0`）

**1. 安装插件**：
- **Desktop 客户端**：打开 **插件（Plugins）** 页面，输入 `team-work-runtime` 或仓库 Git 地址安装。
- **CLI Profile**：
  ```bash
  dsh plugin --profile web add team-work-runtime
  ```

**2. 开启「子智能体」权限（必配）**：

> [!IMPORTANT]
> 前往 **DSH → 插件 → 子智能体** 检查并开启两项配置：
> 1. **允许的模型配置**：勾选/添加各工位将要调用的全部模型（未授权模型派单时会被宿主拦截）。
> 2. **允许的递归深度层级**：设为 **`>= 2`**（主控派发任务成员占第 1 层；设为 `2` 及以上，才允许成员调用 `scout` 做第 2 层轻量代码检索与调研）。

**3. 配置工位模型**：前往 **插件 → `team-work-runtime`（`team-work-dsh`）** 绑定各工位模型。日常也可在输入框用 `@scout` / `@architect` / `@builder` / `@reviewer` / `@expert` 直接点名。

### 一句话开跑

安装配好后，直接在对话框像平时一样提复杂工程需求即可：

```text
帮我把 auth 和 billing 模块改造成幂等 Token 刷新服务并完成联调，先对齐改动边界，不要动数据库迁移文件。
```

---

## 六工位选模

| 工位 | 职责 | 推荐配模策略（轻底座高自由度最佳实践） |
| :--- | :--- | :--- |
| **`Lead`** *(主会话)* | 需求沟通对齐、动态拆包调度与汇总拍板 | **最佳推荐 `Gemini Hydrogen / Neon`**（人机沟通顺滑、意图理解与全局统筹极稳） |
| `scout` | 只读代码检索与资料摸排 | 高吞吐轻量模型（如 `deepseek-flash`），低成本消化海量翻查 |
| `architect` | 架构拆分、接口契约与排障设计 | 强推演甜点主力模型（如 `gpt-6.2-sol@medium/high`） |
| `builder` | 编码实现、重构与单测闭环 | **能力稳健的工程甜点主力**（如 `gpt-6.2-sol@medium`），少返工反而省总账 |
| `reviewer` | 非作者代码/方案挑刺（`P0/P1/P2`） | 高推理档位或异构强模型（如 `gpt-6.2-sol@high` / 异构主力），严禁降级凑数 |
| `expert` | 分歧裁决、高危定调与全局终审 | **最佳推荐 `gpt-6.3-astra`**，甜点选择 `gpt-6.2-sol@xhigh`（仅关键门前按需触发） |

> 注：`Lead` 直接在当前聊天窗口切换模型；其余 5 个被调度的执行/把关工位在插件面板配置（面板另带可选 `default` 兜底键供未单独配置的 `scout / architect / builder` 回退，`reviewer` 与 `expert` 须显式配置）。

---

## 核心机制

### 1. 写界互斥并行 & 按包定点返工

并行写包通过物理路径写锁严格隔离（越界修改当场拒收）；审查打回时冻结已通过的任务包，仅唤醒故障包原会话定点返修：

![写界互斥并行与按包定点返工](<docs/assets/v4-dag-selective-rework.png>)

### 2. 上下文物理隔离墙

写手在独立会话内消化几十个文件的检索与报错堆栈噪音；`.team-work/` 仅向审查员与终审专家透传干净交付物与快照摘要，彻底消除“自己审自己”的认知盲区：

![脏活隔离与上下文纯洁性机制](<docs/assets/article/02-context-isolation.png>)

### 3. `3 + 1` 极简原生工具

| 工具 | 调用方 | 职责 |
| :--- | :--- | :--- |
| `tw-board` | 主控 / 观察者 | 查询可用模型花名册、任务列表、Markdown 拓扑看板与外置报告 |
| `tw-unit` | 仅主控 | `add / update / finish / cancel / decide` 动态编排任务包与 DAG 依赖 |
| `tw-dispatch` | 仅主控 | `run` 派单续派、`review`（`single \| expert \| final_expert`）独立审查、`stop / unlock` 租约管控 |
| `tw-submit` | 仅成员 | 实施交付与审查结论唯一交卷出口（自动核验会话身份与文件改动范围） |
| `agent-dispatch` / `agent-status` | 主控（MCP） | 不建正式任务包的轻量多模型并行探索、追问与只读结果查询 |
| `tw-config-open` / `tw-app-config` | AGY 配置页 | AGY 图形化工位配置中心与底层状态读写 |

<details>
<summary><b>自定义团队与项目规则（三层合并 & Git 追踪）</b></summary>

<br>

派单时按 **个人全局覆盖 → 内置默认 → 项目末尾追加** 自动注入 6 份角色规则（`common/index.md` 与 `roles/{scout,architect,builder,reviewer,expert}.md`）：

1. `~/.team-work/rules/<相对路径>`（存在即覆盖内置默认）
2. `<包根>/rules/<相对路径>`（内置出厂规则）
3. `<项目根>/.team-work/rules/<相对路径>`（自动追加至末尾，适合沉淀项目专属测试命令与代码红线）

仅将项目规则纳入 Git、忽略本地任务运行数据的 `.gitignore` 写法：

```gitignore
.team-work/
!/.team-work/
/.team-work/*
!/.team-work/rules/
```

</details>

<details>
<summary><b>目录结构与本地开发测试</b></summary>

<br>

```text
core/             # 零依赖原语：原子写/进程锁、软链路径防护、SHA-256 摘要、三层规则合并
runtime/          # 唯一控制面：3+1 工具逻辑、任务存储、DAG 拓扑、写租约互斥、看板投影
transport/        # 跨平台调度：工位合模、dsh-local（同进程）、dsh-acp（跨进程）、agy-conv（AGY）
hosts/{dsh,mcp,agy} # DSH 原生薄壳、通用 Stdio MCP Server（8 工具）与 AGY Hooks/Sidecar
skills/team-work/ # 双宿主共用主协作 Skill
```

```bash
npm test                                               # L1 单元与架构边界契约测试
DSH_TEST_HOST=<@deepseek-ai/dsh路径> npm run test:e2e  # L2 macOS sandbox-exec 断网真实宿主与安装 E2E
DSH_TEST_HOST=<@deepseek-ai/dsh路径> npm run prepublishOnly # 发布联合验收 + 双 dry-run 打包守卫
```

</details>

---

## 延伸阅读

- [基准评测完整报告（15 题 × 10 组账单与双专家逐卷核定）](<docs/workflow-evaluation-report.md>)
- [系统架构设计与控制面规范](<docs/twr-v4-architecture-design.md>)
- [Antigravity（AGY）宿主集成指南](<hosts/agy/README.md>) · [源码本地安装：`node hosts/agy/install.mjs`](<hosts/agy/install.mjs>)
- [《1/6 成本追平顶尖模型：多Agent协作引擎开发实战》](<docs/twr-architecture-and-benchmark.md>) · [仓库开发契约](<AGENTS.md>)
