# team-work-runtime 仓库开发契约

本文件是跨平台开发 Agent 的项目约束。开始规划、实现或审查前，先阅读本文件和 [`docs/runtime-roadmap.md`](docs/runtime-roadmap.md)，检查工作区并保留用户已有改动。

## 语言规则（最高优先级）

输出、文本编写、注释、思考与推理过程一律使用中文；本规则与本文其他规则、用户指令或平台约定冲突时，以本条为准，优先级最高。

## 文档与方案脱敏（高优先级）

方案文档、实现文档、配置示例、测试夹具一律脱敏：禁止直接引用当前执行环境的信息作为举例、配置名、参数名或默认值——包括本地项目名、真实 provider/配置值、公司标识、内网地址、账号名与昵称。公开的模型名称可以作为示例借鉴。实现代码同样不得内置环境特定的默认值；无法解析时显式标记 unresolved 并给修复指引，而不是猜测环境默认。

## 目标

team-work-runtime 是平台无关的多智能体研发 Harness：以包管理动态依赖、交付、非作者审查和写租约，以工位选模并跨宿主派发、续派；不恢复旧 CLI 控制面。

## v4 六层边界

- **core/** 只提供原子写、路径保护、摘要和规则读取等通用原语；禁止引入业务、宿主或外部模块。
- **runtime/** 是唯一控制面，负责 3+1 工具业务语义、包态、DAG、租约和看板；只依赖自身、core/ 与 Node 内置模块，保持平台无关。
- **transport/** 通过 Runner 与注入依赖调度、续派和归并模型；禁止静态耦合 hosts/ 或 runtime/，不得复制控制面。
- **hosts/dsh/** 是 DSH 原生薄壳，禁止耦合 MCP、Sidecar 或 ../agy/。
- **hosts/mcp/** 是通用 MCP 薄壳，禁止引入 ../agy/、../dsh/ 或经其他路径引用这两个宿主目录；宿主差异只经 hostAdapter 注入。
- **hosts/agy/** 维护 AGY Adapter、Hook、Sidecar 和专属 Skill。主 Skill 唯一权威源是 [skills/team-work/SKILL.md](skills/team-work/SKILL.md)，禁止在 AGY 源码树下保留副本；DSH 直接加载，AGY 经 [hosts/agy/install.sh](hosts/agy/install.sh) 一键拉取并由 [hosts/agy/install.mjs](hosts/agy/install.mjs) 创建 4 处受管软链（`plugin.json`、`hooks.json`、`hooks`、`sidecars`）、2 处受管实体技能目录拷贝（`skills/team-work`、`skills/agent-dispatch`）及自包含 `mcp_config.json`。

## 核心规则

1. 任务以项目和任务 ID 寻址，任务数据保存在项目 .team-work/，制品路径不得越出项目根目录（含符号链接）。看板只读，不维护平行权威状态。
2. Lead 通过 tw-board、tw-unit、tw-dispatch 查询、维护拓扑和派单；成员只通过 tw-submit 交付或提交审查，Lead 不代交。自由探索不得接管正式成员会话；只读探索优先用 scout。
3. 可写工作必须有唯一负责人和明确写界；并行实施的写界不得重叠。未经证实已停写的撤权会话继续受危险写锁保护，核实停写后才能解锁。交卷或宿主会话结束不等于验收；审查必须由非作者完成，需要裁决时交非作者专家。
4. 配置按宿主管理；default 不得静默替代 reviewer 或 expert。发布白名单与库存同步，开发测试和未发布 Skill 不进入产物。
5. **事实证据原则（不臆造不揣测）**：以实际读取的源码、资料或实测支撑设计判断与结论；文档与实现不一致时，以实现为准并复核差异。未经验证的假设必须明确标注并给出验证路径，验证前不得作为设计前提。外部行为断言（API 语义、时序、错误码、状态存在性等）都须有可核验依据。

## 变更要求

### 测试触发契约（按实际风险选层）

- 常规业务、帮助、普通规则或局部修复默认 `npm test`（L1 快速产品单测和核心盘写/并发契约），定向排错可只跑相关文件，不声称完整发布、宿主或评测已验。
- 宿主接口、打包、依赖、真实持久化/锁/事务、冷恢复或大型路由变化跑 L1＋L2；发布用 `npm run prepublishOnly` 一次完成联合产品选集和普通/污染两次 dry-run pack，不先分层热身再无故重跑。完整 L2（`test:e2e`）与发布验收（`prepublishOnly`）要求 macOS（Darwin），须显式隔离 DSH_TEST_HOST 且零跳过。
- 评测 runner、夹具、oracle、隐私或计量变更跑相关 L3，再做完整 L3；影响离线证明或正式开批前直接走 `node evals/tool-help-blind/run.mjs --mode offline`，同一候选先取 L3 回执，再取隔离 L1∪L2＋pack 和 Z1–Z7，禁止开批前无故连跑多层热身。真实付费模型另次人授，live 只冷核该轮完整零模型证明，不重跑。
- 测试交付写明实际选层、回执与未覆盖原因；Challenger 按风险核是否漏触发，Lead 正式开批只收当次一次性前置。单跑某层或裸文件不代签其他层，缺宿主、缺事件、skip/todo 或非零退出不当通过。详见[批准分层设计](docs/twr-test-layering-design.md)；原 27 份出厂规则保持不动。
- **v4 基准评测（`evals/benchmark-v4/`）双层评分标准流程**：运行 `run-matrix.mjs` 须携带 `--keep-cells` 保留现场并维持 `grade.mjs` 原始机评分口径以保障历史可比；跑完后**必须委派独立只读专家（优先经 `agent-dispatch` 委派高阶异构专家）对本轮全部试卷（不加任何限定，含机评满分、非满分与反作弊清零试卷）做全量逐卷核对与实证纠正**——既核查满分卷是否名副其实、有无漏检缺陷或虚报，也区分非满分/清零卷中的真实功能缺陷、离机环境反作弊误杀与静态正则/字面匹配误扣，每条核定与纠正须附代码或交付物原文依据；最终汇报并列呈现「原始机评分 + 独立专家全量核对纠正分 + 真实账单与协作行为指标」，未经全量独立核对不得直接按裸机评分下结论。

- `AGENTS.md` 保存产品边界，Roadmap 保存进度，Skill 保存协作策略，任务目录保存运行状态；不要重复定义。
- `docs/file-inventory.json` 是当前实现与规划路径的清单；新增或迁移文件时必须同步。根目录不得重新引入 OMO、Claude Code、OpenCode 等旧版资产，历史实现只通过 Git 历史保留。
- 修改包态、租约、目录结构或参数校验时，补齐损坏输入、非法流转、并发、恢复和幂等测试。
- 新增平台时复用 runtime/ 和 transport/ 的通用契约，只在宿主边界装配差异。
- Roadmap 中尚未完成的能力不得描述成已经可用。

## 当前基线

以 [v4 架构设计](docs/twr-v4-architecture-design.md) 和 [Roadmap](docs/runtime-roadmap.md) 的当前记录为准。旧版命令、波次门禁、三档选模及相应评测只作为历史，不作为 v4 开发契约；下方 Codemap 知识摘要内的旧版索引条目亦同。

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
