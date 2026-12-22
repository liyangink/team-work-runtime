# team-work-runtime v4 架构设计（拟议基线）

> [!NOTE]
> 本文档描述 **拟议中的 v4 架构设计与演进方向**，尚未在仓库中实现。文中所有目录结构、工具 Schema、配置格式与存储结构均为拟议设计；涉及现有代码的引用均基于当前仓库实际文件。配置与示例均已脱敏。

---

## 1. 背景、定位与设计原则

### 1.1 为什么重构而不是修补 v3

v3（工具中心重写）验证了目录即状态、非作者审查与租约隔离等核心思路，但在长期迭代后暴露出结构性瓶颈：

- **官僚化控制面抑制 Lead 发挥**：OpenSpec 多阶段流、刚性波次机、`intent/lease/keyseal` 重型簿记、强制人工盖章门与高频工具约束，使 Lead 把主要精力消耗在“怎么调用工具通关”，而非任务分析、拆包与人机沟通。
- **上下文重复搬运**：Intent、方案正文、包描述与报告在不同工具的入参与回吐间反复序列化与复制，消耗大量 Token 且易产生多处修改不一致。
- **拓扑僵化与恢复成本高**：遇到需求调整、拆分包出错或临时插单修复时，难以原地增删改包，往往被迫作废重开。
- **平台耦合不对称**：早期设计偏向单边终端 CLI + 插件补丁形态，未从底层解耦出“一套通用核心 + 各自薄宿主壳”的简洁架构。

v4 的目标是在顶尖大模型原生能力已经成熟的前提下，剥离与宿主平台重合的控制逻辑，把 Harness 收敛到**多智能体协作不可或缺的最小刚性底座**。

### 1.2 v4 核心定位与价值

1. **工位专才化与异构调度**：按 `scout / architect / builder / reviewer / expert` 划分工位，按特长与性价比动态派发异构模型协同工作。
2. **上下文隔离与并行聚焦**：以动态包（Unit）作为上下文隔离边界，前置调研与实现噪声留在各自会话，支持无依赖包高并发推进。
3. **非作者审查与专家终裁**：保留 TWR 最核心的纠错与防盲区价值——物理隔离作者与审查者，引入异构视角发现设计缺陷与边界漏洞（同时通过软规则抑制过度防御）。

### 1.3 人类介入第一定律

- **讨论探索期**：Lead 与用户一步一问自由共创，直至确认需求目标、范围边界与关键约束；此阶段不强迫套用协作工作流。
- **确认后自治期**：一旦目标与方案基线拍板，默认**静音自治运行**。
- **仅在两类真阻塞下主动打扰**：
  1. 需求或实现显著超出原定边界；
  2. 撞上既定设计约束或系统内在矛盾，无法在不改需求/架构的前提下绕过（排除 Agent 自己写错代码、调错参数导致的局部报错）。
- **用户兜底权**：用户可随时主动叫停（保留现场、可恢复可变道），以及在关键里程碑做开放式人工验收。

### 1.4 全局三层分离

| 层级 | 职责归属 | 说明 |
| :--- | :--- | :--- |
| **层 1：宿主与旗舰模型原生层** | 宿主平台 + Lead/成员原生工具 | 自由人机对话、进展汇报、原生文件读写与搜索、Git 分支与 Worktree 生命周期。**TWR 零染指**，不造替代工具。 |
| **层 2：TWR 协作控制面** | `core/` + `runtime/` + `transport/` | 工位花名册管理、异构会话派发与唤醒、动态包 DAG 与同任务写界互斥、非作者审查强制校验、持久化任务看板。 |
| **层 3：软品味与工位规则层** | `rules/` + `skills/` | 工位行为守则（如 Architect 产出改动面清单、Reviewer 抑制过度挑刺、分级标注 `P0/P1/P2`）。软性指引，不做硬拦截。 |

### 1.5 彻底废弃 v3（不并存、不设开关切换）

- **全新主版本直接替代**：v4 作为全新大版本发布，新包中**直接删除 `runtime-v3/`、旧版 `tw`/`tw-progress`/旧版 `tw-dispatch` 与 `tiers` 体系**。
- **不保留运行开关或命名隔离**：不在同一宿主进程中维护 v3/v4 双控制面并存开关，也不做 `tw4-*` 临时改名过渡。
- **任务存储隔离不强迁**：v4 直接使用 `.team-work/tasks/<taskId>/`（`task.json` 显式标记 `schema: "twr/v4"`）。遇到遗留 v3 格式任务目录时，明确拒绝读取并提示先归档或清理，不做向后硬兼容或原地迁移。

---

## 2. 核心业务形态与流转方式

### 2.1 三种典型研发流

v4 不设预设的固定阶段机（无 `proposal -> design -> implement -> e2e` 强制状态链），Lead 根据任务性质自由组合包序列：

- **大型任务流**：Lead 与用户对齐需求后（可选派多路 `scout` 并行调研）-> 派 `architect` 产出一份完整设计文档 -> 派多视角异构 `reviewer` 审设计 -> Lead 依方案拆分为基础层包、并行模块包、联调集成包派发 `builder` -> 发起整体代码审查（多视角 `reviewer` + 关键处 `expert`）-> 定向修复包与回归 -> 完成向用户汇报。
- **探索调研流**：直接并发多路 `scout` 或 `architect` 从不同视角查代码、查可行性并输出报告，Lead 综合结论后调用 `tw-unit(action: "finish")` 结案或免拆包直接答复用户。
- **快速问题定位与修复流**：`architect` 或 `scout` 定位并给出小改动方案（可选异构速审）-> `builder` 修复与自测 -> `reviewer` 走查确认 -> `tw-unit(action: "finish")` 结案交付。

### 2.2 以「包（Unit）」为一等单位，取消刚性波次

v4 彻底取消跨阶段的“波（Wave）”状态机与刚性门禁集合：

- **包（Unit）** 是唯一调度、写界分配与审查挂载的一等工作单元。
- 每个包通过 `kind` 描述其当前任务属性（如 `research` / `design` / `code` / `integration` / `test` / `fix`），可按需随运行随时 `add`、`update`、`finish` 或 `cancel`。
- 依赖关系由包上的 `dependsOn` 构成有向无环图（DAG），自然形成可并行推进的拓扑层级（`L0`, `L1`, `L2`...），无需人工维护“波”容器。

### 2.3 包生命周期状态机（闭环修正版）

```mermaid
flowchart LR
  pending["pending 等待依赖或首次派发"] -->|"tw-dispatch run"| running["running 执行中"]
  running -->|"tw-submit completed"| reviewing["reviewing 待审或待结案"]
  running -->|"tw-submit blocked / 异常退出 / stop"| blocked["blocked 异常暂停"]
  blocked -->|"无 retired_unsafe 锁: tw-dispatch run"| running
  reviewing -->|"tw-unit finish"| done["done 已完成"]
  reviewing -->|"tw-dispatch run 返工"| running
  done -->|"tw-dispatch run 重新打开返工"| running
  pending -->|"tw-unit cancel"| cancelled["cancelled 已作废"]
  reviewing -->|"无活跃会话且无锁: tw-unit cancel"| cancelled
  blocked -->|"无活跃会话且无锁: tw-unit cancel"| cancelled
```

**完整合法迁移与核心语义区分**：

- **`tw-dispatch stop`（撤销当前执行资格并设写防）**：仅对 `running` 生效。立即撤销当前 `attemptId` 的有效交卷资格（拒收迟到提交），向宿主发出取消请求并释放活跃槽位；只要该包持有写界，立即将包状态置为 `blocked` 并置写租约为 `retired_unsafe`。若宿主不支持外部物理强杀（如 AGY 返回 `hostStopRequired: true`），Runtime 如实提示 Lead/用户在宿主 UI 手动点击停止。
- **`tw-dispatch unlock`（仅解除危险写锁，绝不伪造运行态）**：Lead 检查工作区（并经宿主确认停止或人工确认已停写）后调用 `unlock`。**`unlock` 仅清除 `retired_unsafe` 租约锁，包状态保持无锁 `blocked`（待重新派发或作废）**；只有再次调用 `tw-dispatch run` 成功启动新 `attemptId` 后，包才进入 `running`。禁止在 `retired_unsafe` 未解除前直接重派或作废。
- **`tw-unit finish`（显式结案出口）**：将 `reviewing` 态包推进至 `done`。无论是免审调研包、还是经过审查且 Lead 判断风险可接受的包，均由此统一收尾；遗漏审查或未闭环 `P0/P1` 继续靠看板软告警保持对用户的完全透明，不设卡死门。
- **`tw-unit cancel`（作废包）**：要求包当前无活跃会话且无 `retired_unsafe` 锁（若在 `running` 须先 `stop` 并 `unlock`）。`cancelled` 包退出活跃写界互斥与常规看板推进；若下游仍有依赖该包的未完成节点，下游显式标出“依赖已失效”告警由 Lead 决定改依赖或绕过，不静默删边。
- **任务完成推导**：任务整体是否完成直接由全部非 `cancelled` 包是否均到达 `done` 推导（含未闭环软告警汇总）。

### 2.4 内容零搬运与「方案 → 包」关联机制（输入输出双向零搬运）

针对 v3 中最耗 Token 的内容重复搬运问题，v4 将目标确立为 **长文单次生产、多处引用**：

1. **输入端按引用传递（Read by Path）**：方案设计文档、调研综述、长篇审查报告均以磁盘文件形式存在（项目文档路径或 `reports/<id>.md`）。派发成员与审查者时，仅传文件路径（`contextFiles: [...]`）由成员按需直接读取全文。**不强行按包切分方案章节锚点**，也不强绑 OpenSpec 式的多副本维护，提倡大任务维护单份设计方案并在文档集中章节统一定义参数/契约。
2. **输出端零二次序列化（`reportPath | reportMarkdown`）**：`tw-submit` 支持互斥的 `reportPath` 与 `reportMarkdown`。若成员（如 `architect`）已用原生文件工具将方案直接写入项目文件，交卷时只需传入 `reportPath` 与简短 `summary`，Runtime 校验路径合法性并计算字节摘要，彻底免除“写完文件再在工具入参全文吐一遍”的浪费；无产品写权的只读成员（如 `scout` / `reviewer`）传 `reportMarkdown`，由 Runtime 原子落盘至 `reports/<id>.md`。
3. **本包私有聚焦信息按值传（`focus`）**：派单参数仅保留 2–4 行本包聚焦目标（`focus`）、写界（`writeScope`）与前置依赖（`dependsOn`）。
4. **三方配合保障“方案 → 包”不漏项**：Architect 规则引导末尾附《改动面与模块依赖清单》 -> Lead 拆包映射 `writeScope` 与 `dependsOn` -> Runtime 守住同任务物理写界互斥与无环 -> Reviewer 在总体/关键审查时对照方案全文核对边界完整性。

---

## 3. 最小干预边界与底线清单（选择 A）

v4 放弃“替模型做所有判断”的全流程硬管控，明确划分**绝对不可绕过的物理/隔离红线**与**仅作信息透传的软高亮信号**。

### 3.1 严格硬拦截（Hard Gates）

Runtime 仅保留以下核心强拦截，其余一律不阻断流程：

1. **同任务内写界互斥与可确认越界拒收**
   - **互斥作用域明确为“同任务内”**：多独立 Task 并行本就应由 Lead 通过宿主原生 Git Worktree 做工作区物理隔离，v4 不造跨任务全局协调锁。
   - **以租约自身状态互斥（严禁以 Unit 状态代替）**：写界互斥判定以 `writeLeases` 是否存在 `active` 或 `retired_unsafe` 记录为准，而不以 `unit.status` 为准。只要旧租约尚未完成释放（例如包已交卷转 `reviewing`、或已调 `finish`，但宿主该轮回合尚未实际结束），依然参与冲突判定并禁止覆盖、重派或修改其 `writeScope`。
   - **联合物理身份校验**：派单前联合执行词法路径包含/交叠判定与物理路径身份规范化（防 macOS 大小写别名如 `src/Auth` vs `src/auth` 及符号链接穿透）。
   - **可确认越界拒收**：写包（`writeScope.length > 0`）调用 `tw-submit` 时，`changedFiles` 为**必填数组**（无文件改动传 `[]`）；一旦申报或核查发现越出批准 `writeScope` 或 `projectRoot` 当场拒收。只读包严禁申报写产物。（由于成员可调宿主原生文件工具，此硬拦截的工程契约准确表述为：**阻止已知冲突派发、拒收可确认越界交付**，而非宿主级文件系统沙箱。）
2. **非作者审查与三模式门禁**
   - 每个包持久化记录历史全部产出者 `authorSessionIds[]`（带宿主命名空间限定）与 `authorModels[]`。
   - `tw-dispatch review` 收敛为三语义模式 **`single`（常规非作者审查，显式 `stations`/`models` 支持多席） / `expert`（局部专家裁决） / `final_expert`（最终全局专家终审）**；历史 `cross` 仅在运行期兼容归一或只读等同 `single`。
   - 发起审查时，强制拦截任何曾为目标包产出者的历史作者会话参与；`single` 新席未显式指定 `models` 时按**异构优先**选路（① 非作者键且异于全部作者家族 → ② 同家族不同模型键 → ③ 仅无非作者候选时回原池同模独立会话兜底，零报错降级），**不设单独的单模审查告警**，模型多样性缺口统一由花名册级 `station_coverage_weak` 提示。
   - **局部 `expert` 事前软拦截**：对实施写包（`writeScope.length > 0` 且 `kind` 非 `design`/`spec`/`research`），若其最新交付尚无有效 `single`（兼容历史 `cross`）常规审查，直派 `expert` 且未提供非空 `reason` 时在锁内前置拒发（`EXPERT_REVIEW_REQUIRES_REASON`，零持久化残留、不启动会话）；补传非空 `reason` 后放行并在审计中留痕。
   - **`final_expert` 锁内准入**：非取消包非空，均为 `done` 或 `reviewing` 且有对应的最新交付；无未释放写租约、无在途 `owner`（含 `launchPending`）。`targetUnitIds` 省略或传 `[]` 时自动全选活跃包；显式非空去重后须恰好全覆盖。不就绪报 `FINAL_EXPERT_NOT_READY`，`reason`/`force`/续派不可绕过。
3. **DAG 无环与依赖守护（可显式绕过）**
   - `tw-unit add / update` 修改 `dependsOn` 时硬检环路。
   - `tw-dispatch run` 若前置依赖尚未 `done` 默认拦截；允许 Lead 显式传入 `force: true` 与 `reason` 强行启动并在看板与审计历史留痕。**`force` 仅能绕过依赖就绪，绝不可绕过写界互斥与非作者检查。**

### 3.2 软高亮与看板留痕（Soft Alerts，不建死门）

下列风险信号**不设硬门、不中断执行、不设独立阻塞审批流程**，全部实时计算并在看板 `alerts` 高亮透传：

| 信号标识 | 触发条件 | 看板呈现与处置权 |
| :--- | :--- | :--- |
| `doc_drifted` | 派发时冻结的 `contextFiles` 磁盘字节摘要发生变化 | 标红受影响包与变更文件，由 Lead 决定放行、补充通知或停跑重派。 |
| `review_stale` | 冻结交付已过期，且有旧目标包缺失，或其未取消的最新交付尚无有效非作者审查 | 仅当每个旧目标均已取消或其最新交付已有有效非作者审查时省略旧告警；有效打回也算已审，不等于批准，不改变旧审查的过期事实。 |
| `workspace_dirty` | 写包启动前后工作区出现未归属脏文件（排除同任务其他 `running` 包的 `writeScope`） | 仅提醒 Lead 用原生 Git 核查或清理，不误杀同任务并行包，不阻断交卷。 |
| `rework_high` | 同一活跃包的有效返工次数 ≥ 2 | 首跑、启动失败、重复投递、审查重跑不计；已有有效终审席时提示结合终审分诊或核对边界，不再催派局部 `expert`。仅告警，不锁重试。 |
| `unreviewed_done` | 写包经 `tw-unit finish` 结案但尚无针对其最新 `deliveryId` 的有效非作者审查（**不限审查模式**，`single` / 历史 `cross` / `expert` / `final_expert` 的有效独立审查均可消除，但不免除再次直派 `expert` 时的常规审查理由检查） | 看板及收尾汇报显式标明未独立审查，对用户透明。 |
| `final_expert_pending` | 活跃包非空；`none` 时仅全 `done` 提醒，已有终审但未批准时全为 `done`/`reviewing` 即提示，`approved` 不提示 | 常驻 `finalExpertStatus` 与 `finalExpertReviewId`；按序提示先收口租约/写者、等待本轮、连续有效打回 ≥ 2 轮则分诊，否则覆盖全部已交卷活跃包派审。批准仍要求最新轮完整收口、目标与当前最新交付一致、未过期、有效非作者席齐全且全席批准、P0/P1 为零。 |
| `open_critical_findings` | `P0/P1` 尚未被较晚发起的干净复审消解；复审可覆盖受影响包最新交付，或覆盖已 `done` 的关联 `fix` 包最新交付 | 保留问题包与 `reviewId`；终审未闭环为警告，不推断已接受风险。定向返工交卷后直接联合复验，无需重复 `single`；连续有效打回 ≥ 2 轮暂停重复返工，转 Lead 分诊。确认误报、越界或非红线可接受风险可明示依据和未批准事实后收尾，不消警、不改判。 |
| `dependency_cancelled` | 某活跃包前置依赖列表中的包已被 `cancelled` | 提醒 Lead 修改 `dependsOn` 或在 `run` 时用 `force + reason` 绕过。 |
| `station_coverage_weak` | `reviewer` / `expert` 未显式配置，或全局可区分独立模型 `< 3` 个 | `tw-board` 与配置检查显式提醒用户补充独立模型配置，保障异构审查质量。 |

---

## 4. 代码分层、模块边界与双宿主集成

### 4.1 “唯一通用层 + 两个薄宿主壳”全景图

v4 严格划清**业务通用层**、**DSH 原生集成**与**MCP/AGY 宿主集成**的物理边界：全仓**仅存在一份 `runtime/tools.mjs` 与 `transport/orchestrator.mjs`**，DSH 插件直接同进程调用，MCP Server 则仅作协议翻译层，不存在任何两套重复业务实现。

```mermaid
flowchart TB
  subgraph host_dsh ["hosts/dsh/ (仅 DSH 原生集成，零 MCP)"]
    dsh_entry["index.mjs：读 DSH 配置，注册原生 4 工具与身份绑定"]
    dsh_ui["client/badge.js：DSH 配置页与徽标"]
  end

  subgraph host_mcp ["hosts/mcp/ + hosts/agy/ (仅 MCP 协议与 AGY 配套)"]
    mcp_bin["bin/tw-mcp.mjs -> hosts/mcp/server.mjs：MCP 协议薄壳"]
    agy_ext["hosts/agy/：AGY 配置、防递归 Hook、twr-wakeup Sidecar 与观战面板"]
  end

  subgraph shared ["全仓唯一通用层（既不懂 MCP 协议，也不懂 DSH 插件 API）"]
    rt_tools["runtime/tools.mjs：3+1 工具的唯一定义、Schema 与业务入口"]
    rt_core["runtime/：store(task.json) / dag / leases / board 投影"]
    trans["transport/：orchestrator 调度 + dsh-local / dsh-acp / agy-conv 三个 Runner"]
    infra["core/：原子写、文件锁、物理路径防护、摘要、三层规则合并"]
  end

  dsh_entry --> rt_tools
  mcp_bin --> rt_tools
  rt_tools --> rt_core
  rt_tools --> trans
  rt_core --> infra
  trans --> infra
```

### 4.2 拟议目录树与职责边界

```text
core/                        # 通用底层原语（不含任何 TWR 业务概念）
  fs-atomic.mjs              # 原子写、文件锁、标准存储错误类
  path-guard.mjs             # 工作区边界校验、真实 inode/大小写规范化路径身份比对
  digest.mjs                 # 明确区分字节摘要（文件/报告）与规范化结构摘要（快照）
  rules-loader.mjs           # 用户 ~/.team-work/rules/ 优先 -> 出厂 rules/ -> 项目 .team-work/rules/ 追加

runtime/                     # 全仓唯一的 TWR 控制面实现（废除 v3 后直接命名 runtime/）
  store.mjs                  # task.json 唯一权威态读写、三步落盘提交、history.jsonl 追加、reports 管理
  dag.mjs                    # 拓扑分层 (L0/L1...)、环路校验、依赖失效与前置守护
  leases.mjs                 # 同任务写界互斥矩阵、retired_unsafe 锁管理
  board.mjs                  # 共享只读 projectBoard(task) 投影函数 + GFM Markdown 渲染
  tools.mjs                  # tw-board / tw-unit / tw-dispatch / tw-submit 唯一 Schema 与纯 JS 执行器

transport/                   # 跨平台执行抽象与调度（不含 MCP 协议代码）
  runner.mjs                 # Runner 4 方法深接口：readStations / launch / inspect / cancel
  runners/
    dsh-local.mjs            # DSH 同进程子代理（基于宿主 exec/subagents 身份绑定）
    dsh-acp.mjs              # 跨进程 ACP 协议驱动（复用于 MCP 宿主连本机 DSH）
    agy-conv.mjs             # AGY 本地会话 API 驱动（基于 Sidecar）
  orchestrator.mjs           # 内存合并花名册、MODEL_UNRESOLVED 校验、并发异步池、冷重启对账、agent-* 逻辑

hosts/
  dsh/                       # 仅 DSH 原生集成（完全不碰 MCP）
    index.mjs                # 读取 DSH profile stations、注入 dsh-local、直接注册 runtime/tools.mjs
    client/badge.js          # DSH 设置页（stations 编辑）与输入栏席位徽标（无额外自定义侧栏）
  mcp/                       # 唯一懂 MCP 协议的薄壳（服务 AGY 或任意 MCP 宿主）
    server.mjs               # 装配 dsh-acp + agy-conv，把 runtime/tools.mjs + agent-* + App 工具转成 MCP
  agy/                       # AGY 宿主专属外围组件
    mcp_config.json          # AGY 挂载 tw-mcp 声明
    config-store.mjs         # AGY 侧 stations 配置存储（用户公共可达路径）
    hooks/record-conv.mjs    # 防递归成员表（member-convs.json）与 MCP 调用身份关联（direct-call-bind.json）
    sidecars/twr-wakeup/     # 唤醒服务、AGY RPC、与主面板视图（panel.html/panel.js）

rules/                       # v4 出厂默认工位规则库（升级提醒：若老用户 ~/.team-work/rules/ 残留旧 v3 规则如含旧命令的 expert/，需清理以免覆盖 v4 出厂规则）
bin/
  tw-mcp.mjs                 # 唯一服务端二进制入口，启动 hosts/mcp/server.mjs
```

### 4.3 两条控制链路对照与首版宿主范围

- **一条 `tw-dispatch` 请求如何走通同一份通用逻辑？**
  - **DSH 当 Lead**：`DSH 会话` -> `hosts/dsh/index.mjs`（注入宿主 `callerSessionId`）-> **`runtime/tools.mjs`** -> **`transport/orchestrator.mjs`** -> `dsh-local.mjs` -> DSH 同进程子代理。
  - **AGY 当 Lead**：`AGY 会话` -> `hosts/mcp/server.mjs`（经 `record-conv.mjs` 校验非成员越权）-> **`同一份 runtime/tools.mjs`** -> **`同一份 transport/orchestrator.mjs`** -> `dsh-acp.mjs`（进本机 DSH 观战）或 `agy-conv.mjs`（创建 AGY 对话）。
- **首版双宿主能力边界（务实写实）**：
  - 首版明确交付：**DSH 当 Lead 仅打通本地 `dsh-local` 调用**；**AGY 当 Lead 通过 `tw-mcp` 混派 `agy-conv` 与 `dsh-acp`**。
  - 由于现有 AGY 创建对话与 Sidecar 唤醒链路强依赖 AGY 主对话 ID 定位项目与投递通知，**“DSH 当 Lead 反向调用 AGY 成员”仅在 `Runner` 接口层保留架构对称性，首版明确标注为远期扩展，不在首版强行落地**。

### 4.4 成员调用 `tw-submit` 通路与 CLI 取舍（不改 `dsh-acp` 职责）

- **不改造 `dsh-acp` 职责**：保持 `dsh-acp` 仅做 ACP 会话连接、配置屏蔽与收发调度，不把“注入临时 MCP Server”强塞进 `dsh-acp`。
- **首选纯工具零 CLI 通路**：
  - `hosts/dsh/index.mjs` 向 DSH 宿主同时注册 4 个原生工具；DSH 同进程内由 `dsh-local` 拉起的子代理同样可见该 4 工具，因此在 `hosts/dsh/index.mjs`（或统一入口）按 `parentSession` / 归属表强制拦截成员自调 `tw-unit` 与 `tw-dispatch`。当经 `dsh-acp` 跨进程拉起 DSH 成员时，继续复用现有 `dsh/configure_connection` 的 `denyTools` 能力，**只屏蔽 Lead 管理工具 `["tw-board", "tw-unit", "tw-dispatch"]`，天然放行原生 `tw-submit`**，由 DSH 原生执行上下文 `exec.agent.id` 直接锁定调用身份。
  - AGY 成员会话共享全局 MCP 工具，沿用并更新 `hosts/agy/hooks/record-conv.mjs` + `member-convs.json` + `direct-call-bind.json`：对成员会话采取 Fail-Closed 白名单策略，**仅放行 `tw-submit`（及只读 `tw-board`），一并拦截 `tw-unit`、`tw-dispatch`、`tw-config-open`、`tw-app-config` 与 `agent-spawn` / `agent-followup`**，同步将原派发绑定字段从 `args.task` 切至 `taskId`，在 `tw-submit` 调用瞬间锁定真实成员会话与初始 `attemptId`。
- **极薄 CLI 兜底预案**：如果实施前的最小验证证明某些运行环境下 ACP 成员无法调用原生 `tw-submit`，才退回保留一个**仅含成员交卷单入口的极薄 CLI（`tw submit`）** 供其经终端调用；绝不重新引入任何给 Lead 用的复杂 CLI 工具链。

### 4.5 自由探索工具（`agent-*`）与 MCP 10 工具预算

- **工具数严格控制在 `<= 10`**：
  - `runtime/tools.mjs` 暴露 `4` 个（`tw-board` / `tw-unit` / `tw-dispatch` / `tw-submit`）；
  - 纯异构自由探索组 `4` 个（`agent-models` / `agent-spawn` / `agent-followup` / `agent-status`）；
  - MCP 配置页 App 工具合并状态读/写接口后收口为 `2` 个（`tw-config-open` + `tw-app-config`）；合计 **10 个**，严格不超客户端限制。
- **配置统一与会话隔离**：
  - `agent-*` 全面废除 `tier:<tier>`，同步改用 `station:<station>` 或精确模型标识。
  - 所有受 `tw-dispatch` 派发的会话在注册表标记 `mode: "managed"`，自由探索会话标记 `mode: "direct"`；**严禁通过 `agent-followup` 或 `agent-status(cancel)` 介入 `managed` 会话**，杜绝绕过写界锁偷改工作区。

### 4.6 hosts/mcp 多宿主 Adapter 边界

[`hosts/mcp/server.mjs`](../hosts/mcp/server.mjs) 只负责通用 MCP 协议、工具注册和调度，不引用 AGY 或 DSH 宿主目录。宿主差异通过 `hostAdapter` 注入：选择默认平台、解析宿主会话身份、构造运行依赖、补充握手说明和装饰工具回执；不在 MCP 层复制控制面业务。

[`bin/tw-mcp.mjs`](../bin/tw-mcp.mjs) 在 `--host agy` 时才懒加载 [AGY Adapter](../hosts/agy/mcp-adapter.mjs)，接入配置、Hook 会话绑定、Sidecar 唤醒和观战链接。不带 `--host` 时仍暴露同一组 8 个工具，但没有宿主主动唤醒，配置只读且禁止保存；成员交卷仍要求可验证的会话身份和绑定。

---

## 5. 工具面设计（`3 + 1` 工具）

全部采用**短横线命名**、**必填 `projectRoot` 定位项目**（仅 `tw-board` 无 `taskId` 查全局花名册时可选）与**浅层强类型 JSON Schema**。

### 5.1 工具总览

| 工具名称 | 调用方 | 职责定位 |
| :--- | :--- | :--- |
| **`tw-board`** | Lead / 观察者 | 只读查询：在线模型目录与合并花名册 + 活跃任务、单任务 Markdown 拓扑看板、或外置报告分页读取。 |
| **`tw-unit`** | Lead | 包拓扑管理：批量/单条 `add`、`update`，显式结案 `finish`，以及 `cancel`；支持增量回吐变更结果。 |
| **`tw-dispatch`** | Lead | 调度与安全控制：`run`（支持 `inlineUnit` 与 `modelOverride`）、`review`（常规 `single`[支持显式多席] / 局部 `expert` 裁决 / 覆盖全部已交卷活跃包的 `final_expert`）、`stop`、`unlock`。 |
| **`tw-submit`** | 所有协作成员 | 统一交卷出口：无论调研、方案、编码还是审查/专家结论，均通过同一入口凭真实绑定身份与 `attemptId` 提交。 |

### 5.2 各工具详细契约（拟议 Schema）

#### 1. `tw-board`（只读查询）
- **入参**：
  - `{}` 或 `{ projectRoot? }`：返回① 各在线宿主的可用模型目录（用于 `agent-*` 直派或 `modelOverride`）；② 合并后的 `stations` 花名册（含缺项及 `< 3` 区分模型提醒 `station_coverage_weak`）；③ 若传 `projectRoot`，附带当前项目活跃任务列表。
  - `{ projectRoot, taskId }`：严守**纯只读**约定——若检测到存在非本进程当前内存托管的遗留 `running` 会话，可按需调用 `runner.inspect` 获取实时存活观察，但**仅在返回的实时告警与看板视图中展示异常及待恢复提示，绝不修改 `task.json`**（实际状态收敛由启动恢复流程或下一次 `tw-dispatch` 写操作在锁内完成），确保与外部 UI 复用 `projectBoard(task)` 的结果完全一致。投影顶部常驻只读派生字段 `finalExpertStatus`（`none | running | changes_requested | failed | stale | approved`）与 `finalExpertReviewId`，包行模型透出 `latestReportPath`、`latestReviewReportPaths` 与带 `@effort` 的 `modelLabel`，生成包含实时 `alerts` 与 `L0 / L1 / L2...` 拓扑层级的 **标准 GFM Markdown 表格**。
  - `{ projectRoot, taskId, reportId, offset?, limit? }`：按段读取 `reports/<reportId>.md` 外置正文，`offset`（从 0 起）与 `limit`（默认 `12000`、上限 `48000`）单位均为 **UTF-16 字符数（码元），非行数**；本地具备读文件工具时可直接读取 `reportPath`（同步透传于 `settleAttempt`、唤醒事件与看板行）；当 `truncated && limit < 2000` 时在页眉附带单位防误用提示。
- **明确裁剪**：不使用 ASCII 树状图；不提供 `format: "json"` 参数，也不写 `board.json` 中间缓存——AGY 右侧栏等可视化面板直接复用只读投影函数 `projectBoard(task)` 读取 `task.json`。

#### 2. `tw-unit`（包拓扑与结案管理）
- **入参**：`{ projectRoot, taskId, action: "add" | "update" | "finish" | "cancel", units?: [...], unit?: {...}, unitId?, reason? }`
  - `taskId` 强制校验安全命名白名单 `/^[a-z0-9][a-z0-9-]{0,63}$/`。
  - 首次 `add` 时采用独占建目录与锁初始化，免除前置空开单命令，并剔除冗余的任务级 `baselineDocs`（统一由各包 `contextFiles` 与字节摘要负责漂移监测）。
  - 支持 `units: [...]` 单次批量增改多包，默认仅返回**本次变更包、受影响依赖边与新增告警**，避免连续单加 `N` 个包累计回吐 `O(N^2)` 行冗余看板；完整全局拓扑按需调 `tw-board`。
  - `action: "finish"`：允许将 `reviewing` 态包显式推进至 `done`；遗漏审查或未消解 `P0/P1` 保留在实时告警内。
- **包属性可变性矩阵**：

| 属性 | 可变条件 | 说明 |
| :--- | :--- | :--- |
| `title` / `focus` / `contextFiles` | 随时可改 | 若包正处 `running`，不篡改已在跑 `attempt` 冻结的 `inputSnapshot`，仅提示变更将在下轮生效或需人工发补充说明。 |
| `dependsOn` | 非 `done` / 非 `cancelled` 时可改 | 硬检无环；修改不强杀在跑会话，对未来派单/重派生效。 |
| `writeScope` | 仅当无 `running` 且无 `retired_unsafe` 租约时可改 | 运行中扩缩写界必须先 `stop` 并 `unlock` 后再改。 |
| `kind` / `id` | **不可变** | 类型或标识变更须先 `cancel` 再建新包。 |

#### 3. `tw-dispatch`（调度、多席审查与租约控制）
- **入参**：
  - `action: "run"`：`{ projectRoot, taskId, unitId?, inlineUnit?, station?, modelOverride?, force?, reason?, followupToSessionId? }`
    - `inlineUnit` 支持小任务一步建包并起跑（重名即报错拒绝）；`modelOverride` 默认省略以沿用工位预设（含 `effort`），确需覆盖时按宿主能力传入——支持独立 `effort` 的宿主（如 DSH）按需传 `provider/model@effort` 或带 `effort` 对象，**AGY 宿主使用带强度后缀的精确模型 ID 且禁止另传独立 `effort`（否则报 `AGY_EFFORT_UNSUPPORTED`）**；显式缺 `effort` 时不隐式回填。
    - **防崩溃两段落盘与最小补偿**：在锁内先行生成递增 `attemptId` 预置 `prepared` 记录并抢占 `writeLeases`，再释放锁调 `Runner.launch` 异步回填 `sessionRef`（状态机 `prepared -> launching -> running -> settled | unknown`）。启动结果按三类处理：① `rejected`（确认未起）-> 锁内撤销预占、恢复原态且**不计返工**；② `unknown` 且已有 `sessionRef` -> 保留租约按原会话 `inspect` 对账；③ `unknown` 且未拿到 `sessionRef`（如 AGY 创建超时 `AGY_CREATE_UNKNOWN`）-> 写包转 `blocked + retired_unsafe`，给出宿主核查指引，核实后走既有 `unlock` 恢复（禁止盲目自动重投）。
  - `action: "review"`：`{ projectRoot, taskId, targetUnitIds?, mode?: "single" | "expert" | "final_expert", stations?, models?, focus?, contextFiles?, reason?, fresh?, followup?, followupReviewId?, seatSessionIds? }`
    - **三模式与目标**：`single` 常规非作者审查（默认单席、异构优先，显式 `stations`/`models` 可多席）；`expert` 局部专家裁决（理由软拦截见 §3.1）。两者均须传非空 `targetUnitIds`，否则报 `INVALID_PARAMS`；历史 `cross` 兼容为 `single`。`final_expert` 默认全 `done` 后冷启首审，实际准入与全量目标见 §3.1；打回后定向返工交卷即按准入直接联合复验，不重复 `single`，批准后再 `finish` 待结案包。`models` 默认走工位预设；显式覆盖遵循宿主 `effort` 规则（AGY 禁传独立 `effort`，否则报 `AGY_EFFORT_UNSUPPORTED`），不隐式回填。
    - **冻结目标与统一复验上下文**：冻结 `targets: [{ unitId, deliveryId }]`，逐席分配 `seatId`/`attemptId`，注入 `reviewId` 并排除历史作者。复审默认续原席，可显式指定 `followupReviewId`/`seatSessionIds`；`fresh: true` 仅强制新开，与显式续派互斥。锁内按同模式族（`single`/历史 `cross` 同族，局部与终审专家各自独立）及目标交集倒查，跳过无有效结论的轮次，遇历史完整干净批准截断，否则取最近有效打回为锚，不因过期丢弃。三模式的新席与续席均带错题本（打回席与交付差异，不代表当前批准、不落盘）；近期报告索引仍仅新席可见。终审有锚时用定向复验替换全局首审指令，只核原阻塞闭环、期间改动直接影响与新增包。回显 `review.seats[].modelLabel`（含 `@effort`），结算与唤醒透传 `reportId`/`reportPath`。
  - `action: "stop"`：`{ projectRoot, taskId, unitId, reason }`
    - 立即撤销目标包当前活跃 `attemptId` 的提交资格，向 Runner 发送 `cancel(sessionRef)`，有写界者置 `blocked` + `retired_unsafe`。若 Runner 返回 `hostStopRequired: true`（如 AGY），明示要求在宿主 UI 手动停止，绝不假装已停写。
  - `action: "unlock"`：`{ projectRoot, taskId, unitId, verificationNote }`
    - 解锁前尽量经 `runner.inspect` 确认对应会话已不在 `running` 态（若 Runner 无法确认停写则要求显式人机确认后清除）。清除 `retired_unsafe` 租约锁，**包保留在 `blocked` 态**等待后续 `run` 或 `cancel`。

#### 4. `tw-submit`（全成员统一交卷）
- **入参**：
  - `{ projectRoot, taskId, unitId?, reviewId?, status: "completed" | "blocked", summary, changedFiles?, reportPath?, reportMarkdown?, verdict?, affectedUnitIds?, severityCounts?: { p0, p1, p2 } }`
- **锁内核心校验与幂等收敛**：
  - **绑定原始 `attemptId` 与防迟到覆写**：宿主绑定回调必须锁定发起该次调用时的**原始 `attemptId`**（禁止仅凭 `sessionKey` 事后反查最新轮次）；对于无法可靠区分旧轮与新轮的宿主，旧轮尚未确认结算前禁止直接复用原会话。旧轮次迟到交卷当场拒绝；同一 `attemptId` 重复交卷仅在摘要与产出一致时幂等通过，内容冲突则拒绝。
  - **写包强校验与 `Delivery` 边界**：**只有 Owner 的 `completed` 交卷才生成不可变 `deliveryId`**（附按路径记录的产品文件字节摘要及删除标记）并将包转入 `reviewing`；`blocked` 交卷仅记录在对应 `Attempt` 中，保留上一版 `latestDeliveryId` 不破坏已有成果与旧审查状态。写包（`writeScope.length > 0`）强制 `changedFiles` 为数组（允许 `[]`），联合 `path-guard` 拒绝越界交付；若此时宿主该轮已确认结束，锁内同步释放 `writeLeases`（否则保留租约至 `onSettled` 确认停写后释放）。
  - **多席审查交卷定位**：审查/专家角色凭 `reviewId` 归档到对应审查席位（`seatId + attemptId + status`，不要求强传单数 `unitId`），可选注明 `affectedUnitIds` 精确定位多包联审里具体哪个包有缺陷。**Reviewer 异常退出或未交卷仅标记对应审查席位失败，绝不逆转或阻塞目标业务包状态**；所有席位进入终态后汇总标记本次审查结束（区分完整收卷与部分失败）。
  - **输出零搬运**：`reportPath` 与 `reportMarkdown` 互斥；传 `reportPath` 时检验在 `projectRoot` 内存在并算字节摘要；传 `reportMarkdown` 时落盘 `reports/<id>.md`。
- **宿主结算 vs 交卷收敛表**：

| 宿主观察状态 | `tw-submit` 事实 | Runtime 处理 |
| :--- | :--- | :--- |
| 会话已结束 | 已有效交卷 | 锁内确认交付并释放活跃写租约，记录 `deliveryId` / 审查席位并唤醒 Lead。 |
| 会话已结束 | **未调 `tw-submit`** | Owner 标记 `attempt` 失败、包转 `blocked (NO_SUBMISSION)`、写包保留 `retired_unsafe`；Reviewer 仅标记对应 `seatId` 为 `failed`（不改目标包态）；均仅保留末轮文本供诊断，绝不伪造正式交卷，立即唤醒 Lead。 |
| 仍在运行 | 已调 `tw-submit` | 锁内登记业务结果并保留活跃 `writeLeases`，待 `onSettled` 确认该轮结束后释放写租约。 |
| 断连/重启 | 未知 | 保留租约与 `unknown` 态，在视图暴露异常并在下次写操作或启动恢复时经 `runner.inspect` 对账。 |

---

## 6. 配置模型（Stations、可选 `default` 与双宿主自治）

### 6.1 废弃 `tiers`，切换为 `stations` + 可选 `default` 兜底槽

旧版 `tiers`（`junior / senior / expert`）彻底废除，v4 全面改用语义工位 **`stations`**，并允许配一个可选的 **`default`** 兜底槽：

| 键名 | 核心职能 | 典型模型偏好示例（脱敏） |
| :--- | :--- | :--- |
| `scout` | 轻量只读探索、代码定位、资料归纳 | 高速低成本模型（如 `<fast-scout-model>`） |
| `architect` | 底层数据结构、分层设计、复杂排障分析 | 高推演与结构化设计模型（如 `<architect-model>`） |
| `builder` | 编码实现、重构、单元测试与边改边测 | 代码执行与工具稳健模型（如 `<coder-model>`） |
| `reviewer` | 非作者代码/方案审查、多视角异构独立审查 | 建议配多个不同家族候选（如 `<reviewer-model-a>`, `<reviewer-model-b>`） |
| `expert` | 核心卡点或异构分歧时的最终技术裁决 | 高上限旗舰推理模型（如 `<expert-model>`） |
| `default` *(可选)* | 未单独指定的普通工位（如 `scout`/`builder`）显式回落槽 | 通用平衡模型（如 `<default-workhorse-model>`） |

- **工位未配置选模规则**：
  - `scout` / `architect` / `builder` 若未单独配置，先尝试回落到 `default`；若 `default` 也未配置，则显式报错 `MODEL_UNRESOLVED` 并返回当前在线可用模型清单，供 Lead 用 `modelOverride` 显式顶岗或引导用户补配。
  - **独立审查与专家提醒**：若 `reviewer` 或 `expert` 未显式配置，或全局花名册中**可区分的独立模型总数少于 3 个**，`tw-board` 与配置状态返回显式软提醒（`station_coverage_weak`），提示用户补足多视角区分度（至少 3 个区分模型以发挥异构纠错效力）。
- **纯异构 `agent-models` 与真实可用性裁决**：
  - `agent-models` 与无参 `tw-board` 同时返回两类信息：**① 各在线宿主的实时/可用模型目录**（允许 Lead 显式传入直派，哪怕不在 `stations` 内）与 **② 按工位归类的合并 `stations` 花名册**；
  - 通道连通性与参数格式由 `Runner` 检验，模型在目标宿主上是否真正可用由目标宿主在启动会话切换模型时最终裁决（失败立即销毁空会话报错，绝不静默换模）。

### 6.2 统一模型对象格式与双宿主各自管各自

- **统一使用拆分对象 `{ provider, model, effort? }`**：完全对齐仓库现行字段习惯，放弃容易触发字符串分割歧义的 `"modelRef"` 拼接字串；AGY 侧模型对象固定 `"provider": "agy"` 且**禁止传独立 `effort`**（使用模型自身带强度后缀的精确 ID）。
- **双宿主物理隔离配置 + 内存融合**：
  - `hosts/dsh` 仅读写 DSH 当前 profile 的 plugin settings（仅写 DSH 侧可运行条目的 `stations`）。
  - `hosts/agy` 将 AGY 负责的 `stations` 落盘在双宿主均权限可达且固定约定的用户公共路径（例如 `~/.team-work/agy-stations.json`，而非仅 AGY 私有插件变量目录），不写死全局合并大文件。
  - `transport/orchestrator.mjs` 每次通过各宿主挂入的 `Runner.readStations()` 在内存动态合并去重为单一花名册视图，互不跨宿主改写配置。

**脱敏配置结构示例（拟议）：**

DSH 宿主配置片段：

```json
{
  "schema": "twr/v4-host-config",
  "stations": {
    "architect": [
      { "provider": "<provider-a>", "model": "<architect-model>", "effort": "high" }
    ],
    "builder": [
      { "provider": "<provider-a>", "model": "<coder-model>", "effort": "medium" }
    ],
    "reviewer": [
      { "provider": "<provider-b>", "model": "<reviewer-model-a>" }
    ]
  }
}
```

AGY 宿主配置片段：

```json
{
  "schema": "twr/v4-host-config",
  "stations": {
    "scout": [
      { "provider": "agy", "model": "<fast-scout-model>" }
    ],
    "reviewer": [
      { "provider": "agy", "model": "<reviewer-model-b>" }
    ],
    "expert": [
      { "provider": "agy", "model": "<expert-model>" }
    ]
  }
}
```

---

## 7. 底层存储模型

### 7.1 三类存储资产与严格写入顺序

任务目录固定位于 `.team-work/tasks/<taskId>/`（完全替代 v3 存储布局）：

1. **`task.json`（唯一权威当前态）**：全部锁内状态读取与提交的唯一真相源；含递增 `revision`。
2. **`history.jsonl`（纯追加审计日志）**：仅作人类排查与故障追溯依据，不参与状态推导重建。
3. **`reports/<reportId>.md`（外置长正文）**：未在项目内落盘的调研/审查正文写为不可变报告文件（或由 `reportPath` 指向已落盘项目文件）。

**三类文件原子提交与跨进程并发保护**：
- `core/fs-atomic.mjs` 采用带 `pid` 探活的跨 OS 进程文件锁并统一 `realpath(projectRoot)`（覆盖 AGY `tw-mcp` 进程与 DSH 原生插件跨进程同时读写同一任务的场景）。
- 任何异步回调（含 `onSettled`）写盘前必须在文件锁内**重读最新 `task.json`** 再合并提交，绝不拿内存旧快照覆写。
- 每次锁内写操作严格按 **① 原子写入不可变报告文件 -> ② 原子替换 `task.json`（携带最新 `revision` 与 `lastOpId`，作为唯一业务提交点） -> ③ 按 `revision` 追加一条 `history.jsonl`**。若在②前崩溃，仅留孤儿报告可安全忽略；若在③前崩溃，以 `task.json` 为准，支持诊断补齐或幂等重试。

### 7.2 `task.json` 完整脱敏结构示例（拟议）

```json
{
  "schema": "twr/v4",
  "taskId": "auth-refactor",
  "title": "认证模块解耦与 Token 刷新重构",
  "projectRoot": "/path/to/workspace",
  "revision": 14,
  "lastOpId": "op-9c41f2",
  "createdAt": "2026-12-13T10:00:00Z",
  "updatedAt": "2026-12-13T11:30:00Z",
  "units": {
    "base-types": {
      "id": "base-types",
      "title": "抽离认证核心类型与接口契约",
      "kind": "code",
      "status": "done",
      "focus": "在 types 目录定义统一会话与刷新结果类型并附基础单测",
      "writeScope": ["src/auth/types/", "tests/auth/types.test.mjs"],
      "dependsOn": [],
      "contextFiles": ["docs/auth-refactor-design.md"],
      "contextDigest": { "docs/auth-refactor-design.md": "sha256:9f82c10e..." },
      "authorSessionIds": ["dsh:sess-b01"],
      "authorModels": ["<provider-a>/<coder-model>"],
      "reworkCount": 0,
      "currentAttemptId": "att-001",
      "latestDeliveryId": "del-001",
      "latestSummary": "已完成核心类型拆分与 12 项契约单测，全部通过。"
    },
    "token-svc": {
      "id": "token-svc",
      "title": "实现无锁 Token 刷新服务",
      "kind": "code",
      "status": "running",
      "focus": "基于 base-types 实现并发请求合并刷新逻辑",
      "writeScope": ["src/auth/token/"],
      "dependsOn": ["base-types"],
      "contextFiles": ["docs/auth-refactor-design.md"],
      "contextDigest": { "docs/auth-refactor-design.md": "sha256:9f82c10e..." },
      "authorSessionIds": ["dsh:sess-a12"],
      "authorModels": ["<provider-a>/<coder-model>"],
      "reworkCount": 0,
      "currentAttemptId": "att-002",
      "latestDeliveryId": null
    }
  },
  "writeLeases": {
    "token-svc": {
      "unitId": "token-svc",
      "paths": ["src/auth/token/"],
      "attemptId": "att-002",
      "state": "active",
      "acquiredAt": "2026-12-13T11:20:00Z"
    }
  },
  "attempts": {
    "att-001": {
      "attemptId": "att-001",
      "unitId": "base-types",
      "reviewId": null,
      "sessionKey": "dsh:sess-b01",
      "role": "owner",
      "transportState": "settled",
      "deliveryId": "del-001"
    },
    "att-002": {
      "attemptId": "att-002",
      "unitId": "token-svc",
      "reviewId": null,
      "sessionKey": "dsh:sess-a12",
      "role": "owner",
      "transportState": "running",
      "deliveryId": null
    },
    "att-r01": {
      "attemptId": "att-r01",
      "unitId": null,
      "reviewId": "rev-001",
      "sessionKey": "agy:sess-r01",
      "role": "reviewer",
      "transportState": "settled",
      "deliveryId": null
    },
    "att-r02": {
      "attemptId": "att-r02",
      "unitId": null,
      "reviewId": "rev-001",
      "sessionKey": "dsh:sess-r02",
      "role": "reviewer",
      "transportState": "settled",
      "deliveryId": null
    }
  },
  "deliveries": {
    "del-001": {
      "deliveryId": "del-001",
      "unitId": "base-types",
      "attemptId": "att-001",
      "changedFiles": ["src/auth/types/index.mjs", "tests/auth/types.test.mjs"],
      "fileDigests": {
        "src/auth/types/index.mjs": "sha256:7c3d8a01...",
        "tests/auth/types.test.mjs": "sha256:1b4ef920..."
      },
      "reportPath": "reports/rpt-001.md",
      "reportDigest": "sha256:41a2b90c...",
      "createdAt": "2026-12-13T11:05:00Z"
    }
  },
  "sessions": {
    "dsh:sess-b01": {
      "sessionKey": "dsh:sess-b01",
      "runner": "dsh-acp",
      "hostSessionId": "sess-b01",
      "mode": "managed",
      "station": "builder",
      "model": { "provider": "<provider-a>", "model": "<coder-model>", "effort": "medium" },
      "status": "completed"
    },
    "dsh:sess-a12": {
      "sessionKey": "dsh:sess-a12",
      "runner": "dsh-acp",
      "hostSessionId": "sess-a12",
      "mode": "managed",
      "station": "builder",
      "model": { "provider": "<provider-a>", "model": "<coder-model>", "effort": "medium" },
      "status": "running"
    },
    "agy:sess-r01": {
      "sessionKey": "agy:sess-r01",
      "runner": "agy-conv",
      "hostSessionId": "sess-r01",
      "mode": "managed",
      "station": "reviewer",
      "model": { "provider": "agy", "model": "<reviewer-model-b>" },
      "status": "completed"
    },
    "dsh:sess-r02": {
      "sessionKey": "dsh:sess-r02",
      "runner": "dsh-acp",
      "hostSessionId": "sess-r02",
      "mode": "managed",
      "station": "reviewer",
      "model": { "provider": "<provider-b>", "model": "<reviewer-model-a>" },
      "status": "completed"
    }
  },
  "reviews": {
    "rev-001": {
      "reviewId": "rev-001",
      "mode": "single",
      "targets": [{ "unitId": "base-types", "deliveryId": "del-001" }],
      "expectedSeats": 2,
      "stale": false,
      "resolved": true,
      "seats": [
        {
          "seatId": "seat-1",
          "attemptId": "att-r01",
          "sessionKey": "agy:sess-r01",
          "status": "completed",
          "verdict": "approved",
          "affectedUnitIds": [],
          "severityCounts": { "p0": 0, "p1": 0, "p2": 1 },
          "reportPath": "reports/rpt-r01.md"
        },
        {
          "seatId": "seat-2",
          "attemptId": "att-r02",
          "sessionKey": "dsh:sess-r02",
          "status": "completed",
          "verdict": "approved",
          "affectedUnitIds": [],
          "severityCounts": { "p0": 0, "p1": 0, "p2": 0 },
          "reportPath": "reports/rpt-r02.md"
        }
      ],
      "createdAt": "2026-12-13T11:15:00Z"
    }
  },
  "pendingWake": {
    "targetEndpoint": "agy:lead-conv-id",
    "revision": 14,
    "status": "sent"
  },
  "alerts": []
}
```

### 7.3 `Runner` 4 方法深接口契约（拟议伪代码）

```typescript
readStations(ctx): Promise<StationRoster>

launch(req: {
  mode: "new" | "followup" | "resume",
  attemptId: string,
  sessionRef?: HostSessionRef,
  projectRoot: string,
  leadContext?: { conversationId?: string },
  model: { provider: string, model: string, effort?: string },
  title: string,
  prompt: string,
  onBound: (sessionRef: HostSessionRef) => Promise<void>,
  onProgress?: (event: ProgressEvent) => void,
  onSettled: (outcome: SettledOutcome) => Promise<void>,
}): Promise<LaunchReceipt> // 区分 accepted / rejected / unknown

inspect(sessionRef: HostSessionRef): Promise<SessionObservation>
cancel(sessionRef: HostSessionRef): Promise<{ state: "stopped" | "requested" | "unsupported" | "unknown", hostStopRequired?: boolean }>
```

---

## 8. 现有仓库资产复用、清理与前置验证矩阵

### 8.1 精确可剥离复用资产

严格按功能与耦合度剥离纯原语，**禁止把耦合 `runtime-v3/domain/*` 的整文件拉入通用层**：

| 现有仓库精确路径 | 复用去向 | 精确剥离说明 |
| :--- | :--- | :--- |
| `policy/kernel.mjs`（仅前 27 行） | `core/digest.mjs` | 仅抽离 `digestValue`、`digestBytes` 与 `BYTES_DIGEST_ALGORITHM`；剔除后半段 `tier`/WorkGraph 逻辑。 |
| `runtime-v3/persistence/transactions.mjs`、`store-error.mjs` | `core/fs-atomic.mjs` | 零领域耦合，直接复用 `atomicWrite`、`atomicJson`、`withOwnerLock` 与 `StoreError`。 |
| `runtime-v3/persistence/file-artifact-repository.mjs`（仅路径/inode 函数）与 `paths.mjs`（仅安全边界函数） | `core/path-guard.mjs` | 仅提取防逃逸校验、`readStableArtifactBytes` 与 `inspectWritableIdentity` / `writableIdentityOverlap`；**剔除 `.team-work/tasks` 硬编码、v3 `validateBinding` 与 `domain/invariants.mjs` 依赖**。 |
| `runtime-v3/domain/writable.mjs`（纯词法函数） | `runtime/leases.mjs` | 复用 `writablePathsOverlap` 与 `normalizeProjectPath`，剔除 v3 `:artifactKind` 修饰解析。 |
| `runtime-v3/rules.mjs`（仅三层合并骨架） | `core/rules-loader.mjs` | **仅提取**“用户全局优先 -> 缺失回退出厂 -> 项目根追加”合并算法；剔除 `workflow/definitions/engineering.json` 与 v3 场景锁定。 |
| `mcp/platforms/{acp-client.mjs, dsh-acp.mjs, agy-conversation.mjs}`、`mcp/sidecar-client.mjs` | `transport/runners/` | 复用 ACP 与 AGY 传输实现，升级配置格式为 `{ provider, model, effort? }`，按 `Runner` 4 方法收敛；**保持 `dsh-acp` 职责纯净，且在纯原生 `tw-submit` 模式下关闭默认 `requireTwCli = true` 的旧 `tw --version` 强制预检（仅启用极薄 CLI 预案时检查）**。 |
| `mcp/execution-engine.mjs`、`mcp/notifier.mjs` | `transport/orchestrator.mjs` | 复用并发调度、异步轮询、看门狗与唤醒机制；切换至 `stations` 并区分 `direct` vs `managed` 会话。 |
| `mcp/panel-projection.mjs`、`agy/hooks/record-conv.mjs` | `hosts/agy/` 与跨进程安全 | 明确两者实为跨进程防递归表（`member-convs.json`）、MCP 调用绑定（`direct-call-bind.json`）及观战流缓存（`streams/`），升级白名单至 `3+1` 工具后继续复用。 |
| `agy/sidecars/twr-wakeup/index.mjs` | `hosts/agy/sidecars/twr-wakeup/` | 升级唤醒话术模板并对接 `projectBoard(task)`；**已知历史缺陷：`createRpcServer`（第 1140 行）漏 `createServerFn = net.createServer` 参数默认值致 RPC Socket 启动失败，v4 改造时一并修复。** |
| `dsh/subagent-session.js` | `transport/runners/dsh-local.mjs` | 复用 DSH 子代理会话状态探测与回执确认机制，清理旧 v3 `# 派单（key: ...）` 正则耦合。 |
| `mcp/tools.mjs` 中的 `agent-*` 与 `mcp/app-ui.mjs` | `hosts/mcp/server.mjs` | `agent-*` 同步迁入 `stations` 并禁碰 `managed` 会话；配置 App 工具读写接口合二为一控制总工具数 `<= 10`。 |

### 8.2 随新包彻底删除的 v3 资产

发布 v4 主版本时直接从仓库与打包白名单移除以下目录与文件：

- `runtime-v3/` 全目录（含 `cli.mjs`、`derive.mjs`、`waves.mjs`、`gate.mjs`、`intake.mjs`、`recovery-operations.mjs`、`report-validation.mjs`、`store.mjs`、`dsh-map.mjs`、`persistence/commit-recipe.mjs`、`domain/*`、`help/*`、`shell/*`）；
- `workflow/`、`team-work/` 与旧 27 份三档规则；
- 旧 `bin/tw.mjs`、`dsh/tw-tool.js`、`dsh/tw-dispatch.js`（由直接挂载 `runtime/tools.mjs` 的新 `hosts/dsh/index.mjs` 替代）、以及旧 `tiers` 配置结构。

### 8.3 实施前两项最小前置验证

正式大规模编写 `runtime/` 与调度逻辑前，先完成两项极小验证：

1. **三路成员交卷与防伪绑定验证（优先级最高）**：分别实测 `dsh-local`、经 `dsh-acp`（屏蔽 Lead 工具、放行原生 `tw-submit`）和 `agy-conv`（全局 MCP + 防递归 Hook），验证成员能否发现并调用 `tw-submit`、服务端能否绑定真实 `callerSessionId + attemptId`、以及未交卷退出时是否正确进 `blocked (NO_SUBMISSION)`。若 `dsh-acp` 原生工具不可达，立即启用“仅留极薄 `tw submit` CLI”预案。
2. **模拟 Runner 并发与故障收敛测试**：无真实模型开销，覆盖“同任务写界物理路径/大小写交叠拒收”、“旧 `attemptId` 迟到交卷拒收”、“`stop` 后未 `unlock` 禁再派且 `unlock` 不伪转 `running`”、“多包联审期间包产出新版导致旧审查标 `stale`”、以及“落盘中断与冷重启 `inspect` 对账”。
