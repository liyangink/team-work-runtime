# team-work-runtime 仓库开发契约

本文件是跨平台开发 Agent 的项目约束。开始规划、实现或审查前，先阅读本文件和 [`docs/runtime-roadmap.md`](docs/runtime-roadmap.md)，检查工作区并保留用户已有改动。

## 语言规则（最高优先级）

输出、文本编写、注释、思考与推理过程一律使用中文；本规则与本文其他规则、用户指令或平台约定冲突时，以本条为准，优先级最高。

## 文档与方案脱敏（高优先级）

方案文档、实现文档、配置示例、测试夹具一律脱敏：禁止直接引用当前执行环境的信息作为举例、配置名、参数名或默认值——包括本地项目名、真实 provider/配置值、公司标识、内网地址、账号名与昵称。公开的模型名称可以作为示例借鉴。实现代码同样不得内置环境特定的默认值；无法解析时显式标记 unresolved 并给修复指引，而不是猜测环境默认。

## 目标

`team-work-runtime` 是平台无关的多智能体研发 Harness，负责：

1. 任务制品、阶段门禁与可恢复控制（v3 核心：任务目录即状态）；
2. 工作流 Policy 与团队拓扑、成本分档的机器可读定义；
3. 平台绑定（首个目标 DSH）：skill 装载、`tw` CLI、编排层派发与 tier→模型映射。

OpenSpec 是默认 SPEC Provider，由 Workflow 路由；它不是 Runtime 存储后端，也不属于某个 CLI 平台。

## 四个 Module（v3 形态）

- **Workflow**（`workflow/definitions/`）：机器可读的研发阶段、合法边、门禁声明、SPEC/E2E 路由 Policy；gate 推导的数据源。
- **Team-work**（`team-work/policies/` + `team-work/rules/` + `skills/team-work-v3/`）：角色档位、场景拓扑、收敛轮次等 Policy 数据；成员与 Lead 规则库（`rules/common/index.md` 与 `rules/common/<teamScene>.md`、`rules/<角色>/README.md` 与 `rules/<角色>/<场景>/`、`rules/lead/<时点>/`），派单按 role+teamScene 检索注入。TWR 工作流必需职责锁在包内 `## 工作流职责（TWR 固定契约）` 段，不可被外部目录覆盖；角色/场景执行守则在可 DIY 层：同一相对路径优先读用户公共目录 `~/.team-work/rules/`（含空覆盖）、缺失或读失败回退包内出厂默认 `team-work/rules/`，再与项目根 `.team-work/rules/`（仅新目录，不读取旧项目规则树）同名文件追加合并：成员按 `## 规范` / `## 红线` / `## 建议` 三标题，Lead 读整文、时点同文去重，缺失静默跳过。协作策略与判断指引保存在 skill。Policy 是数据，不是代码。
- **CoreRuntime**（`runtime-v3/`，含 domain/persistence 复用件）：`tw` CLI（Lead 与成员的唯一接口）、波次推进/门禁/状态推导纯函数、任务目录读写、deliver/review 调用内同步总检查。原子写、文件锁、路径防逃逸、digest 由 persistence 原语提供。
- **PlatformBinding**：目标形态 = 平台编排工具执行团队拓扑（终端 `tw dispatch-plan` 只投影实际 ready，Lead 按 slot 写一次业务 brief；原生 `tw-dispatch` 插件冻结并直接投递唯一正文）+ skill 装载 + 已验证的父级原通知就绪补充接缝。Runtime 不实现派发循环与 DAG 调度；任务数据必须留在项目 `.team-work/`。

## 核心规则

1. 任务用名字寻址：任务名 = `.team-work/tasks/<name>/` 目录名，项目内唯一；open 重名拒绝。制品路径不得越出项目根目录（含符号链接）。
2. 状态从事实源推导（P1）：intent/scope/reports/decisions/journal 是任务目录内的事实；当前阶段、波次、门禁判定全部可由目录 + Workflow Policy 纯函数重算。不存在平行的权威状态文件。
3. 制品两分法：阶段产出物（deliverable）由 deliver 的 paths 显式登记（路径即身份、digest 快照）；输入上下文（项目已有文件、范围、参考资料）由 objective/派单文本自然语言承载，不登记、不检查存在性。
4. 工具调用是唯一检查点（P2）：deliver/review 调用内做单一、同步、全量的检查，accept/reject 连同全量原因与修复指引当场返回；禁止异步拒绝、禁止对模型不可见的第二层校验。门禁只在阶段流转（P3）：产出物在场 + 检查通过 + 非作者评审在场 + 核心场景 Expert 裁决 + 人工门凭证；每次拒绝必须带恢复边（无死门）。
5. 任务允许从任意研发阶段创建并介入（`--entry`）；门禁只检查当前阶段声明的最低必需输入，历史阶段制品缺失不得默认阻塞。
6. 推进是 dispatch 侧的单一写者：开单、合同确认、决定卡签发、阶段流转与完成按各实际工具入口在任务锁内提交——`dispatch-plan` 是编排机器接口兼无插件终端的推进通道（人读输出），DSH 内由 `tw-dispatch` 调用；卡片以 viewVersion:2、factsVersion:3 的完整公开事实和实际原选项呈现；准备回执的 ready.ref 失鲜须重验，Lead 不取成员正文、不给重复 brief。单 Owner 范围由 plan 准备，本轮实际写界与已登记合同上界分离；锁内保护原材料与选择身份。`status` 只读：返回当前阶段、波次、门禁与实际阻碍，不引导写入，不写任务事实。三命令分工：`status` 查状态、`gate` 查门禁、`dispatch-plan`/`tw-dispatch` 推进。`awaiting-user` 是静止状态：等待期间不派发、不轮询、不代答，只能由新的用户输入恢复；completed 重复调用幂等返回同一完成卡片。
7. `status`（run 别名）与 `gate` 都保持只读；返回实际阻碍、证据和恢复条件，不返可执行的下一步。restore 默认仅预览，只有显式确认且实际授权、停写齐备才覆盖。
8. Agent 声称完成、平台状态完成或消息送达都不代表验收通过；Lead 只能核对流程、制品、证据和复核链是否完整。非作者 Challenger 每轮强制在场（无 accept 不过门）；核心场景还必须由非作者 Expert 给出唯一 --verdict 技术结论（裁决新鲜度：制品变化后旧裁决失效）。Owner 必须独立核验，可用证据接受或提出异议；Lead 不强行裁定技术分歧，三轮仍未收敛时交用户决定。
9. lease/1 格式 4 用 EffectiveContract 表示有效获准合同、DispatchLease 绑定本单的实例、实际 W、材料证据、角色与身份；writerLock 保护未证停写的旧写者。真实具名人授仅签原门一次，委派/消费/撤回与签封分开。C（检查）、F（失败版）、O（条款）来自实际声明事实行，编号不是通过或授权；格式 3（keyseal/1）及更早只读、可信材料另名恢复或明确封存，不能原地续写或伪造新号。模型只供语义（P4）：工具参数只收模型才知道的东西（做了什么、产出在哪、发现什么）；凡 Runtime 能从自己拥有的事实推导的簿记（ID、ref、链接）一律不向模型索要。CLI 的 --help 与拒绝输出即完整 meta（CLI 即接口），不存在第二层 schema。
10. 执行拓扑 = 波次序列与波组 + 平台编排：Owner → Challenger →（core 场景加 Expert）→ 门；多 Owner 并行由平台编排层（`parallel`）执行，可写范围互斥是并行前提；Lead 不得亲自承担成员工作。
11. 每个相对完整工作单元都必须由非作者 Senior 或 Expert 挑战；核心环节还必须由非作者 Expert 作技术内容裁决。挑战者从成本、合理性、事实、推理、需求、边界和失败路径主动找漏洞，并给出证据与最小修正。
12. 每项工作必须有唯一 Owner、范围、完成条件和产物路径。自主讨论与审查最多三轮，之后出用户卡片（追加一轮需显式授权）；用户可批准有目标、有预算的有限追加轮次。
13. 成员通过结构化报告（deliver/review 的 payload）交付；Runtime 记录波次事实并由编排续派，不依赖 N-to-N 实时通信，也不得由 Lead 重写技术结论。团队评分机制已随 v2 删除（如需选模数据由平台侧自行积累，不进任务循环）。
14. standalone 使用不得被可选 SPEC Provider 或未配置的平台绑定阻塞。错误必须保留最后有效制品，并可诊断、重试和恢复。
15. SPEC 与 E2E 都是显式路由：SPEC 按 `auto|required|disabled` 处理；E2E 必须判断适用性但可在有证据时跳过（skip 必须带可定位依据）。E2E 制品问题留在内部小循环，产品缺陷回实施，系统性测试策略缺口才回测试。
16. 需要代码探索或资料检索辅助时，用**只读子派单**模式：junior 档（廉价）模型、可写范围为空的派单、编排层可并行多个。只读子派单不是团队成员或阶段 Owner，不进入收敛、评分和技术裁决，不得修改文件或继续委托；发起成员必须核验并整合其结果。该模式不得依赖可选平台增强。
17. 默认工程 Workflow 在方案审查后和任务完成前分别设置 `design-approval`、`final-acceptance` 人工门禁，默认都为 `required`，可由项目配置改为 `optional|disabled`，但 Agent 不得自行降级。人工批准必须绑定当前制品指纹；批准制品变化后必须重新确认。方案文档是需求、范围与实现方向的人机唯一批准基线，必须用朴实语言完整描述修改点和影响；引用核心代码时只能基于已读取的代码事实，拟议内容必须明确标为伪代码或建议。
18. Runtime 必须把人工门禁、合法边选择、SPEC/E2E 路由收敛为确定性深 Interface；不得要求 Lead 记忆或拼装底层字段。Lead 面向用户只报告完成内容、当前阶段、关键制品、分歧/风险和下一步，不得用工具名或 Runtime 状态黑话替代研发进展。
19. 使用 OpenSpec 时，任务的活动 change 默认与稳定任务名同名。proposal 后按 provider 的 `status/instructions` 推进 design/specs，最后生成 tasks；Agent 只能修改当前活动 change，禁止直接修改 canonical specs、archive 或其他任务的 change。离开 SPEC 后只能更新当前 change 的 `tasks.md` 实施进度，需求或设计变化必须回到 SPEC。**注意：provider 的 v3 接入（route 时的 status/validate 调用）尚未实现，接入前 SPEC 路由仅由显式决定承载。**
20. **事实证据原则（不臆造不揣测）**：一切设计判断与结论推断必须建立在事实证据之上——依赖足够的信息检索与代码探索（宿主、平台、依赖库的语义以源码实现为准；文档承诺与实现不一致时，以实现为准并复核差异）。未经验证的假设必须显式标注为假设并给出验证路径，验证前不得作为设计前提；不得凭直觉、记忆或类比臆造场景、参数语义或外部行为——宁可承认未知并去查证，绝不妄想和猜测。方案中的每个外部行为断言（API 语义、时序、错误码、状态存在性）都应有源码/实测证据支撑或在实施前完成查证。

## 变更要求

### 测试触发契约（按实际风险选层）

- 常规业务、帮助、普通规则或局部修复默认 `npm test`（L1 快速产品单测和核心盘写/并发契约），定向排错可只跑相关文件，不声称完整发布、宿主或评测已验。
- 宿主接口、打包、依赖、真实持久化/锁/事务、冷恢复或大型路由变化跑 L1＋L2；发布用 `npm run prepublishOnly` 一次完成联合产品选集和普通/污染两次 dry-run pack，不先分层热身再无故重跑。完整 L2（`test:e2e`）与发布验收（`prepublishOnly`）要求 macOS（Darwin），须显式隔离 DSH_TEST_HOST 且零跳过。
- 评测 runner、夹具、oracle、隐私或计量变更跑相关 L3，再做完整 L3；影响离线证明或正式开批前直接走 `node evals/tool-help-blind/run.mjs --mode offline`，同一候选先取 L3 回执，再取隔离 L1∪L2＋pack 和 Z1–Z7，禁止开批前无故连跑多层热身。真实付费模型另次人授，live 只冷核该轮完整零模型证明，不重跑。
- 测试交付写明实际选层、回执与未覆盖原因；Challenger 按风险核是否漏触发，Lead 正式开批只收当次一次性前置。单跑某层或裸文件不代签其他层，缺宿主、缺事件、skip/todo 或非零退出不当通过。详见[批准分层设计](docs/twr-test-layering-design.md)；原 27 份出厂规则保持不动。

- `AGENTS.md` 保存产品边界，Roadmap 保存进度，Skill 保存协作策略，任务目录保存运行状态；不要重复定义。
- `docs/file-inventory.json` 是当前实现与规划路径的清单；新增或迁移文件时必须同步。根目录不得重新引入 OMO、Claude Code、OpenCode 等旧版资产，历史实现只通过 Git 历史保留。
- 修改门禁、波次推进、目录结构或 intake 校验时，补齐损坏输入、非法流转、并发、恢复和幂等测试。
- 新增平台时复用 Workflow、Team-work Policy 与 CoreRuntime，只新增绑定层；不得复制波次机和通用团队策略。
- Roadmap 中尚未完成的能力不得描述成已经可用。

## 当前基线

- **Runtime v3（工具中心重写）已完成核心实现与真实任务验证**，验收规约为 `docs/runtime-v3-charter.md`（P1–P6 原则、I1–I10 不变量、台账 20 课处置）。核心：`runtime-v3/`（waves/gate/derive/store/intake/cli）+ `bin/tw.mjs`；当前完整自动套件覆盖核心、插件、E2E 与仓库契约。真实 E2E（code-review 介入、人工门 rework 返工轮）曾完成五次成员交互且零参数拒绝。
- v2 及更早实现（含 OpenCode PlatformPlugin、installer、v2 状态机与全部 v2 测试/文档）已于 2026-08-21 经用户批准删除，仅存于 Git 历史；不得重新引入 v2 状态机、MemberReport 回显契约或 state.json 权威模型。
- **v3.2 团队拓扑与全局选模已完成**：波次机波组化（多包波带 owners、DAG 分层派发与依赖解锁、按包计轮、challenger findings 带包归属选择性重派、聚合裁决新鲜度、reviewedPackages 覆盖快照）、`tw plan` 机械验收、continuation 续派原会话（当期单一冻结正文）、`tw agent-map` 项目运行时映射、候选池的同波家族多样性与可选 effort、wait-inflight 卡与标签规范均已实施。tier→模型配置由当前 DSH profile 的插件 Config `team-work-dsh.tiers` 提供，同一 profile 跨项目共用且无项目覆盖；tw/tw-dispatch 每次操作通过 `TW_DSH_CONFIG` 传调用快照，无宿主终端由调用方显式提供；单对象与候选数组兼容，provider/model 必填，缺档显式 unresolved。项目 `.team-work/platform/dsh.json` 不再读取或创建，遗留文件可手动删除；`.team-work/tasks/<任务>/agents.json`（任务级注册表）保存该任务的 dispatchKey→childId 映射（二阶段切链后只存 mappings）；标签（`阶段·角色[@包] · 简述 #任务名`）仅作侧栏展示分组，不再承担机器寻址——正式成员派发经 `tw-dispatch` 使用冻结 modelRef 直达宿主精确模型解析，普通委派和任务期间的只读助手用原生 subagent/subagent_fork。
- **DSH 绑定（加载范围 >=0.2.0-rc.2）**：允许 >=0.2.0-rc.2 加载，0.2.0-rc.2 / 0.2.1-rc.2 为历史实测，当前精简以 0.2.2-rc.5 真实隔离宿主核验，不将范围声明当作全版本验证。仅注册 tw/tw-dispatch；下线旧委派工具与请求注入，模型和 effort 持久化及冷恢复由宿主原生承载。新宿主用 startActivation 并交由父级接收结果，旧宿主保留 startContinuable 入口，创建拒绝不跨入口重试。Config tiers 可热更新，客户端接入原生插件配置页，来源明确为当前 profile；不读取旧 settings YAML 或项目 dsh.json，不写配置缓存。根 `package.json` 产出的 `team-work-runtime` 仍是唯一市场制品，版本变更由用户授权。0.2.0 适配、自动验证与独立代码复核已完成；隔离 Web 页面加载、编辑和保存通过，真实 LLM、跨进程续聊及最终页面视觉待用户验收。0.2.1 适配与 1.1.4 本地安装进度见 Roadmap，尚未市场发布。旧配置首次导入可能覆盖已保存的 profile tiers，升级前备份两份配置；已改名但导入失败时不自动重导。默认深度 1，成员再开助手须用户允许至少两层，插件不自行提高上限。Phase 2（成本投影）维持否决。
- OpenSpec Provider 代码保留但 v3 接入未实现（见规则 19 注）；OpenCode 支持待核心稳定后按 charter §4 seam 另起薄适配器。

- **当前精简（P0–P4）**：以已批准《TWR 精简与去过度控制》为准；禁止重新引入通用权树、fields DSL、双正文与 Expert 15 格矩阵；实际 parser、唯一公开投影和主 Skill 保持工具边界清楚。三层 27 份出厂规则及旧编排参考原字节保留。盲测旧 A/B 历史实测、预约账不可改写；新 B′ 物理发行冻结与零模型门及完整机械测试以 Roadmap 证据为准，付费模型、部署、升版和发布均另行人授。

<!-- codemap:start -->
## Codemap MCP

**[Important!!!] Whether in the parent agent or in a subagent, always use codemap MCP tools instead of Grep/Read tools. Only fall back to Grep/Read when codemap is unavailable.**

### Tools

| Tool | Use case |
|------|----------|
| `search_code` | Fuzzy keyword or concept search (FTS + vector). For exact name lookup, use find_symbol. |
| `find_symbol` | Exact/prefix/suffix name lookup. Use when you know the symbol name. |
| `get_symbol_detail` | Get a symbol's location, signature, docs, and body. |
| `get_call_chain` | Trace upstream callers and/or downstream callees. |
| `get_type_hierarchy` | Class/interface parent and child hierarchy. |
| `get_dependencies` | Find all symbols that reference a given symbol. |
| `get_graph_stats` | Graph statistics: file/symbol/edge counts. |
| `search_knowledge` | Business rules and architecture docs from codeindex. |
| `run_native_query` | Discover engine/schema, then run native SQL (SQLite) or Cypher (LadybugDB). Count/aggregate structural queries: "how many functions in X?", "which class has most methods?", duplicate names, cross-cutting analysis. |


**Name resolution:** Pass `symbol_name` — simple name (`parse_config`) or qualified (`ClassName.method`). No module prefix needed. `ClassName:method` (Lua) and `ClassName::method` (C++/Rust) forms resolve automatically. **Symbol ID:** `filepath:kind:scopedName` (e.g. `player.py:method:Player.attack`, `models.py:class:Outer.Inner`)

**Slash commands:** `/codemap-exploring`, `/codemap-debugging`, `/codemap-impact-analysis`

### Rules

- **After `get_symbol_detail`: edit immediately.** Do NOT re-Read the same file.
- **Use `search_code` first**, not broad `find_symbol` prefix queries.
- **Use batch queries:** `search_code({matches: ["A", "B"]})`, `find_symbol({symbol_name: ["X", "Y"]})`.
- **For obvious single-file bugs: skip codemap.** Error → Read → Edit.
- **Counting or aggregation questions** (how many, which has most, rank by): use `run_native_query`, NOT read/grep. First discover engine and schema with run_native_query action=schema.
- **Framework call gaps:** use `codemap-rule-authoring` for evidenced event/dispatch/routing conventions; validate the rule and inferred calls.
- **If a subagent is needed, use `general`, not `explore`** (`explore` does not support MCP and cannot call codemap tools).

<!-- codemap:end -->

<!-- codemap:enhance:start -->
## Codemap Knowledge Summary

### Architecture

- [跨模块禁忌] `dsh` 不得实现波次推进、门禁判定或状态推导，只能调用 `runtime-v3` 命令层 → 否则插件与终端两条通道会给出不同的业务结论
- [跨模块禁忌] 任何实现模块不得 import `tests/`；`tests/` 也不得被发布白名单收编 → 否则发布制品会带上测试依赖
- [数据流方向] 任务事实只能经 `cli.mjs` 在任务锁内单次原子提交写入 journal，视图（`artifacts.json`/`packages.json`/报告投影）一律可重建 → 手写视图会让"目录即状态"失效
- [数据流方向] 摘要只能走 `policy` 的 `digestValue` 或 `digestBytes`，两条口径不得互换 → 互换后全部历史任务的指纹与人工批准同时失效
- [数据流方向] 政策数据单向读取：`runtime-v3` 读 `workflow` / `team-work`，数据层不得反向依赖代码
- [一致性红线] `workflow` 的 `teamScene` 必须与 `team-work/policies/default.json` 的 `scenes` 键同名 → 否则 `SCENE_UNKNOWN` 直接失败，或规则文件被当成"全场景公共规则"静默注入
- [一致性红线] 同一 `(stage, outcome)` 只能有一条边；门只有 `requirement === "required"` 被消费 → 多一条即 `WORKFLOW_EDGE_INVALID`，非 required 等于取消该门
- [发布红线] 发布边界只能显式收编（`package.json.files` 无整目录兜底），新增运行时代码未登记则在本地全绿而安装后消失
- [契约红线] 卡片字段经 `shell/public-view.mjs` 白名单投影，"卡片形状"本身是对外契约；新增字段必须显式登记
- [权限红线] 非作者评审每轮强制在场，核心场景另需非作者 Expert 技术裁决；人工门批准必须绑定当前制品指纹，制品变化后旧批准失效
## How to Use These Knowledge Docs

Above is a compact summary. **Before editing, call `search_knowledge(query)` for full business rules/constraints, and `get_dependencies`/`get_call_chain` for callers.** Prefer codemap tools over grep/bash/Read for locating code.
<!-- codemap:enhance:end -->
