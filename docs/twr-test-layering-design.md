# TWR 测试与评测分层：让日常验证只跑一次该跑的测试

**推荐把“改完代码最快知道有没有坏”和“可以发版或开评测批了吗”分为不同入口。** 平时只跑快速产品契约；涉及宿主、发布或持久化边界再跑产品集成；评测底座自己测试自己。正式离线验收在同一个隔离候选上取一次产品证据，不再启动笼统的 `npm test`。本文是 `twr-test-layering-design` 的完整待审批设计，命令和目录布局均为**拟议**，批准设计也不等于实施、发布或实机授权。

## 1. 请批准的四件事

1. **方向与关键取舍。** 稳定的接口是“哪一层对哪项行为负责、什么证据才能放行”，不是“旧文件数够 29 就通过”。L1、L2、L3 是互斥的可执行用例集合；L4 是零模型门与另行授权的真实模型入口，不是另一组默认单测。Z4/Z5 **共享当次同候选 L1∪L2 的实际测试事件和包检查**，不认上次日志、不读勾号猜通过。L1∪L2∪迁出的旧底座测试要能逐项对回旧测试，不拿新总数冲抵漏项。
2. **改与不改。** 本阶段只写本文、[库存](file-inventory.json)和[总路线图](runtime-roadmap.md)、[三任务路线图](twr-post-blind-three-task-roadmap.md)。后续仅在另行实施单改测试布局、测试命令、离线证明的采集与消费、开发说明。既有授权、生产写盘协议、DSH 实现、业务状态机、评分、冻结发行/账/历史文档及现场不改。不装包、不启新服务、不清现场、不做付费请求。四项原分失败、报告误报及四项轻量信号列在 §8，**优化完成后另开修复任务**。运维边界：缺独立宿主、旧 Git 对象、Python/sqlite3、沙箱或依赖时补环境后重跑对应层；不能拿 skip 或另一个 profile 当通过。
3. **全部修改面（后续）。** [包脚本](../package.json#L31-L38) 设三个独立测试入口与显式发布校验，保留 `test:v3` 为产品定向入口；[29 个产品目录套件](#3-逐文件迁移表)纯化/按用例拆分，评测底座迁出；测试支持区收口选集、事件、pack 验证，绝不进发布白名单。[治理组合回归](../tests/tool-help-governance.test.mjs#L88-L106)去掉子跑者，保留每个 G 项证据；[产品证明](../evals/tool-help-blind/verify/product.mjs)、[机械匹配](../evals/tool-help-blind/verify/mechanical.mjs)、[离线汇总](../evals/tool-help-blind/verify/runner.mjs)、[正式批验证](../evals/tool-help-blind/live/batch.mjs#L33-L58)同步换接缝；[入口](../evals/tool-help-blind/run.mjs)及底座单测随之核验。另有两个按 `tests/` 顶层取数的历史专项和一个旧冒烟脚本，冻结、不接新门（§3）；它们不是当前候选的覆盖依据。迁移时更新库存、受移动影响的测试根/依赖、[AGENTS](../AGENTS.md)、[README](../README.md)中的触发指引；不改既有已批准设计与 27 份出厂规则原字节（§7）。
4. **尚未验证及代价。** 下列计时只代表已测工作树和环境；拆后总耗时、不同 Node 版本的机器事件字段、各宿主版本的适配均不是已验收结果。产品要求 Node ≥18，本机只实测 v24.15.0；验收脚本可明示其已验证工具链，不提高安装端版本、不悄悄放宽证据，见 §5、§7。发布校验将要求显式隔离宿主，代价是无宿主机器不能独自宣称可发布；收益是开发机不必为日常修改装宿主。完整评测预检另有成本：原 npm test 没有覆盖那 11 个底座文件，将它们纳入显式预检可能让开批前更慢；本案优化的是日常迭代和重复执行，不承诺每个重门都缩短。测试入口/包元数据变更会改变新候选摘要；**不能拿旧 24 格或旧 offline 锁证给新候选授权**。

## 2. 现在到底跑了什么，为什么不能只改 npm 脚本

- 现在 `npm test = node --test tests/*.test.mjs`，`prepublishOnly = npm test`。29 个文件中包含 1 个旧评测总套件、真实 CLI、npm pack 和真实宿主。没有 `DSH_TEST_HOST` 时相应用例 skip，不是“不存在”；设了就会真的运行。**默认命令不等于跑全套 Z1–Z7，更不会自动跑付费模型。** [评测总套件](../tests/evals-harness.test.mjs#L3330-L3409) import 参数解析、copy/评分/隐私与合成入口；[run 的 main](../evals/tool-help-blind/run.mjs#L27) 才调完整验证。反向依赖是“产品默认测试执行评测底座，而离线评测又执行整个默认测试”，不是已经发生无限递归。另有可实测的同轮重复：G2/3/4/5/6/7/8/9 共 **10 次** `regression(t, …)` 子调用（148、182、224–226、229、343、347、423、425 行），内层清 NODE_TEST_CONTEXT 后重开 node --test，外层仍全跑原文件。
- 原因不是多余的检查：[G1–G10 约定](tool-help-governance-design.md#L1451-L1460)要求组合单跑也有真实例库、收单、失败/恢复和包证据；不能删掉 10 处调用只留名称断言。仅显式选择完整治理组时，才由同一测试入口对该组**展开依赖并按具体用例去重**，完整产品运行则从已执行结果核 G 项；局部只跑文件不得宣称组合门已过。G3 三个 help 套件、G5 三个派发/会话/波次套件、G6 成员帮助、G7 三个评审/意图/核心套件、G8 两个规则套件、G9 两个并发/死门套件均保留原实际成员；G2/G4 保留原筛选和必达标题。空匹配、漏必达、选中但 skip 一律不过。
- 真实执行链：[run](../evals/tool-help-blind/run.mjs#L27-L34) → [runVerification](../evals/tool-help-blind/verify/runner.mjs#L74-L95) → [runProductSuite](../evals/tool-help-blind/verify/product.mjs#L45-L60) → 私有目录复制当前 Git 跟踪＋非忽略未跟踪文件（排除任务状态），固定旧基线、复制真实本地依赖、隔离 HOME/npm/Node，沙箱拒原仓/用户目录与外网、仅放环回 → npm test ＋独立 pack dry-run → [机械证据](../evals/tool-help-blind/verify/mechanical.mjs#L98-L117)。复制不是浪费的同义词：库存和文档历史链接须可读，历史树只有**整树与名单相同**才可写时克隆，源和副本不可共 inode，前后复核四份源/候选及依赖摘要。先消除**重跑**，不以硬链、截断历史复制或在工作树执行代替隔离。
- 已批准[评测重整](twr-eval-redesign.md)和[精简设计的零模型及实机门](twr-runtime-ux-slim-design.md#L442-L447)仍是行为底线。发布包和冷读、保护树、原参考/规则、全量正反例、5+19 实机另批；本设计替换的是验证入口/证明表示，不改批准正文。[历史锁证](../evals/tool-help-blind/results-v2/slim/offline-1c2e5e94-9938-46a0-b795-078692d88584.json)实录 29 文件、856/856、零失败/跳过/取消/todo，产品 suite 176.531 s，pack 106/106 且无 tgz，Z1–Z7 全绿。这个墙钟只含产品套件，不是整个离线门的时间。

**冻结条款如何接替。** 下表是请人工批准的入口变更；不是追改历史设计、历史成绩，亦不把变轻的 `npm test` 解释为“全量”。

| 冻结条款与原证据 | 后续由谁证明 | 覆盖变化与判定 |
|---|---|---|
| [治理设计 §9 波次 3](tool-help-governance-design.md#L1441)、[G9](tool-help-governance-design.md#L1459)：全量 npm test、实包/清单、IO/并发等真实回归；无宿主明确报跳过。批准稿字节由 [G10](../tests/tool-help-governance.test.mjs#L427-L441) 固定。 | 发布用 `release` 一次跑 L1∪L2＋实际 pack；G9 自身的资源和并发断言是其中一组，不启动 release。 | 旧默认 29 件中的产品行为全部保留；旧底座 1 件 32 项改由 L3 负责，不再是每次发版前置。**不是新旧命令覆盖集合相等**：产品与 pack 等价，正式宿主条件收紧为缺失不放行；局部诊断仍可明报 skip。 |
| [评测重整 §9](twr-eval-redesign.md#L168)：原入口在隔离候选跑完整产品，缺宿主须用真宿主补实；[保护树](../evals/tool-help-blind/verify/runner.mjs#L74)冻结正文。 | offline 的 `product` 在原隔离候选、原沙箱取 L1∪L2＋pack，L3 在同轮预检另取底座回执；不以开发机 release 代替隔离候选。 | 完整预检包含旧 29 件的全部职责，并新增原默认没选的 11 件底座自测；产品行为、隔离和宿主实证不减，不许拿另一轮补证。产品证明本身不再含 32 项；缺 L3 或 product 均不签总体通过。 |
| [精简设计 §9.3 第 2、5 条](twr-runtime-ux-slim-design.md#L445-L448)：新候选重跑 npm test、受影响帮助/绑定/盲测专项和真实 pack dry-run，零模型全门无漏项才申请实机。 | 完整 offline 一次：product 的 L1∪L2 覆盖帮助和绑定；同候选普通 pack、独立污染夹具 pack 保留；L3 覆盖盲测专项；Z1–Z7 全过。 | 从“按命令再跑”换成“逐项实际覆盖”；未纳入已跑选集的受影响专项仍需单独实跑，不能凭分类免测。零跳过、候选身份、实包/净账、5+19 另行人授等不变；不改原冻结稿与历史许可。 |

迁出的 [旧底座套件](../tests/evals-harness.test.mjs)有 32 个顶层测试，测计费、评分、临时工作树隔离与评测入口等，不是产品发版文件断言。查当前 `tests/` 的评测模块相对引用，22 个命中行全部在这一件中（有的行含多次 import）；[普通及污染包的逐路径/字节断言](../tests/repository-contract.test.mjs#L14-L79)和 [G9 资源断言](../tests/tool-help-governance.test.mjs#L425)都留在 L2。迁移验收对账原用例而非拿 32 抵产品缺项。

## 3. 逐文件迁移表

**归层以测试证明什么为准，不以文件名或是否碰临时磁盘为准。** 拟保留根 `tests/*.test.mjs` 给 L1（无宿主、不打包、不套跑、无历史重放大矩阵；少量关键持久化契约例外），L2 置 `tests/e2e/`，L3 置 `evals/`，输入夹具/复用函数不以 `.test.mjs` 命名。下表“1+2”指拆成两个物理入口，**一个原测试只登记一次**；保留完整大样本时 L1 使用另有明确语义的小例，不用同标题算两份。默认不靠名称正则筛掉大文件；测试文件内部绝不 import 其他可执行套件来复跑。

| 原 tests 顶层文件（29） | 拟归属、原行为保留位置 |
|---|---|
| [dsh-dispatch.test.mjs](../tests/dsh-dispatch.test.mjs) | 1+2：配置/分块 mock、收单/续派/未发替身在 1；真实 tw 子进程、双 IPC 锁竞争和确实经 CLI 的恢复在 2（120、473、1774、1901、2320、2426–2481、2523 以后）。 |
| [dsh-plugin-e2e.test.mjs](../tests/dsh-plugin-e2e.test.mjs) | 2：真实 Cordis/SessionStore/JSONL/PTC、长文本、签封和撤权、旧格式及 P3 成本；758 的无宿主静态预算可分入 1，不移除独立验收。 |
| [dsh-plugin.test.mjs](../tests/dsh-plugin.test.mjs) | 1：模拟客户端服务与注册/释放、配置和包内资源定位；不因标题有“宿主”就认作真实宿主。 |
| [dsh-subagent-session.test.mjs](../tests/dsh-subagent-session.test.mjs) | 1：以会话替身验证重建、收单与持久读失败，不把未知当不存在。 |
| [e2e-b-matrix.test.mjs](../tests/e2e-b-matrix.test.mjs) | 2：前四项是进程内完整业务流，不是真 DSH；329–334 的四项走真终端/独立接收者，含逐单映射与冷读。 |
| [e2e-root.test.mjs](../tests/e2e-root.test.mjs) | 2：隔离 profile 链接真实根包、执行宿主 dump config/schema 和安装入口；不是 tarball 安装。 |
| [evals-harness.test.mjs](../tests/evals-harness.test.mjs) | 3：整件迁至拟议 evals/evals-harness.test.mjs，含旧通用评测、意图边界和盲测契约。保持各相对 import、项目根、夹具/库存定位，不拆去评分探针。 |
| [help-dsh-skill.test.mjs](../tests/help-dsh-skill.test.mjs) | 1：不读旧参考、命令/参数、规则导航与注入等契约；独立宿主装配已由 L2 验。 |
| [help-lifecycle.test.mjs](../tests/help-lifecycle.test.mjs) | 1+2：帮助/解析、只读和坏输入留 1；完整建项、呈卡、交付及运维例等多步脚本归 2。 |
| [help-member-review.test.mjs](../tests/help-member-review.test.mjs) | 1+2：帮助、精细拒绝及无文件/清单最小闭环留 1；五 verdict＋混用拒绝、实际缺证、完整复审与冻结长流程进 2，保留原子测试及父子名。 |
| [help-recovery-ops.test.mjs](../tests/help-recovery-ops.test.mjs) | 1+2：短帮助、坏参零写留 1；十八例真 argv 及恢复/刷新/归档/坏快照分支（约 5.5 s）整组进 2。 |
| [repository-contract.test.mjs](../tests/repository-contract.test.mjs) | 1+2：轻量元数据/说明/库存及只读契约留 1；首项两次独立 pack（普通仓、带忽略/运行态干扰的 Git 隔离候选）、README 真 bin 在 2。 |
| [runtime-v3-cli.test.mjs](../tests/runtime-v3-cli.test.mjs) | 1+2：parser、拒绝零写、单步读写代表例留 1；完整 code-review/人工门/会话重开、真 bin、故障注入全矩阵及 320 项长资源卡进 2。 |
| [runtime-v3-concurrency.test.mjs](../tests/runtime-v3-concurrency.test.mjs) | 1 为主：实际并发 deliver/dispatch、坏锁回收等最小互斥契约；三种重拆/返工锁序完整组合进 2，不把并发全部放到可跳过的专项。 |
| [runtime-v3-core.test.mjs](../tests/runtime-v3-core.test.mjs) | 1+2：纯推导、授权边/关键门单步例留 1；多轮人工门、裁决新鲜度与整条拓扑闭环归 2。 |
| [runtime-v3-dead-gate.test.mjs](../tests/runtime-v3-dead-gate.test.mjs) | 1+2：原语和代表性幂等/拒绝留 1；多包部分结清、作废/迟到写者/确认撤销矩阵归 2。 |
| [runtime-v3-dsh.test.mjs](../tests/runtime-v3-dsh.test.mjs) | 1+2：档位解析、坏快照、只读 CLI/原生 argv 与宿主替身留 1；真实多轮任务派发与冷恢复场景归 2；不是实机。 |
| [runtime-v3-intake.test.mjs](../tests/runtime-v3-intake.test.mjs) | 1+2：顺序、名字、路径/目录授权及单次快照入账留 1；需整波/多次复评的端到端拒绝与恢复归 2。 |
| [runtime-v3-intent-contract.test.mjs](../tests/runtime-v3-intent-contract.test.mjs) | 1+2：槽位三态、重复 JSON 键、未授权零写留 1；同字节复评、在途/跨包及 DAG 恢复全链留 2。 |
| [runtime-v3-invariants.test.mjs](../tests/runtime-v3-invariants.test.mjs) | 1+2：I1 路径、I2 名字、I4 可重算等核心及小规模物理契约留 1；真实串联签封/重评的长链进 2。 |
| [runtime-v3-keyseal.test.mjs](../tests/runtime-v3-keyseal.test.mjs) | 1+2：纯合同/视图、ready 不重复、原选择及关键原子拒绝留 1；历史版冷读、同版复验次序、DAG、授权撤销、独立进程崩溃/恢复整组进 2。 |
| [runtime-v3-rules-lazy.test.mjs](../tests/runtime-v3-rules-lazy.test.mjs) | 1+2：场景/时点按需加载、去重、失败语义留 1；真实派单/卡推进、长规则加载链归 2。 |
| [runtime-v3-rules.test.mjs](../tests/runtime-v3-rules.test.mjs) | 1+2：三级规则合并、显式空覆盖、热变/失败回退留 1；1093 附近真实独立 bin 和全流程装配在 2。 |
| [runtime-v3-topology.test.mjs](../tests/runtime-v3-topology.test.mjs) | 1+2：DAG/包依赖、环/重叠、轮次基本契约留 1；多包全链路和 538–598 的两种 feature × 四种 mode 八个真实分叉进 2。 |
| [runtime-v3-waves-regression.test.mjs](../tests/runtime-v3-waves-regression.test.mjs) | 1+2：同一波号、在途/冻结/重放最小例留 1；多轮 F5/F9 用户返工、按包解锁/限额/并发组合进 2。 |
| [slim-baseline-probe.test.mjs](../tests/slim-baseline-probe.test.mjs) | 2：6 个 P0 例含 5 个真实宿主、1 个静态但需冻结旧发行；供 P3 共用的探针迁非测试 helper，保留仅直接运行才注册用例的隔离语义。 |
| [tag-agent-auto-register.test.mjs](../tests/tag-agent-auto-register.test.mjs) | 1：标签不改变派单身份/寻址。 |
| [tag-hints-runtime.test.mjs](../tests/tag-hints-runtime.test.mjs) | 1：清退旧写端，只保留 mappings/roles 和权威日志事实。 |
| [tool-help-governance.test.mjs](../tests/tool-help-governance.test.mjs) | 1+2：G1、短帮助/预算/原件契约留 1；真 bin、实际宿主 schema、G7 实际路由与 G9 打包归 2。G2–9 引用的外部回归由组计划在同次真实事件中对账，不再从测试内启动测试。 |

[fixtureTw](../tests/support/v3-fixtures.mjs#L106-L169) 并非全 mock：它可走真实进程内命令并读取临时任务 journal；[fixtureTw 投影](../tests/support/v3-fixtures.mjs#L279-L329)补齐仅供测试的事实。拆分时不把这种回执说成真实宿主收单。宿主探针保留现行可选 skip 以便**定向开发诊断**；完整 L2/发布/正式 offline 模式缺宿主或 PTC 接缝导致 skip，即拒绝放行。环境不得隐式决定默认 L1 的覆盖（设或不设宿主，选集应相同）。

| 原 tool-help-blind 目录的 11 个测试文件（均归 L3，不移入产品） | 目的及执行边界 |
|---|---|
| [cases.test.mjs](../evals/tool-help-blind/cases/cases.test.mjs) | 语义清单、选择和 139 旧处置/85 机械归属。 |
| [core.test.mjs](../evals/tool-help-blind/core/core.test.mjs) | 冻结双臂、pack 及依赖、guard、预算：测的是底座自身，不是产品发版门。 |
| [judge.test.mjs](../evals/tool-help-blind/judge/judge.test.mjs) | 隐私、判分、长证据、签封/预览拒绝。 |
| [scorer.test.mjs](../evals/tool-help-blind/judge/scorer.test.mjs) | 纠偏分、计数/闭合、重试和预期拒绝。 |
| [live.test.mjs](../evals/tool-help-blind/live/live.test.mjs) | 预约账/续批、合成 transport、零连接与保留夹具；部分需隔离宿主。 |
| [native-refusals.test.mjs](../evals/tool-help-blind/live/native-refusals.test.mjs) | 用脚本 transport 验真实原生双工具拒绝，需隔离宿主，不收费。 |
| [rework.test.mjs](../evals/tool-help-blind/live/rework.test.mjs) | 受控纠偏、原生止轮及拒止后审计，部分需隔离宿主。 |
| [entry.test.mjs](../evals/tool-help-blind/verify/entry.test.mjs) | 入口参数、批许可、余批证据与负例；有宿主合成格。 |
| [matrix-equivalence.test.mjs](../evals/tool-help-blind/verify/matrix-equivalence.test.mjs) | 独立等价矩阵/合法包名与额外预览；有宿主脚本格。 |
| [privacy.test.mjs](../evals/tool-help-blind/verify/privacy.test.mjs) | 私有值分类和零请求负例。 |
| [request-proof.test.mjs](../evals/tool-help-blind/verify/request-proof.test.mjs) | 请求来源链、冷读及删改拒绝；有真实零模型宿主探针。 |

因此 L3 是 **11 + 迁来的 1 = 12 个入口**，是评测基础设施的自测而非“一律纯函数”。显式列上述目录，不用 `evals/**/*.test.mjs` 扫全仓：实际另有 prompt-opt-headless-e2e 六件和 twr-external-headless-glm53-e2e 两件，属于不同历史专项，不增删其职责。[底座主套件](../tests/evals-harness.test.mjs#L675-L719)有 Python/sqlite3 探测；[部分 live 自测](../evals/tool-help-blind/live/live.test.mjs#L125-L171)需真宿主但使用受控 transport/本批临时夹具；正式 L3 清单须依赖齐、零外发、无 skip，不能让碰到一份真实 profile 就自动发请求。L3 保留旧套件支持的临时根口径：按[路径判定](../evals/zstd-log.mjs#L295-L318)和[原 product 环境](../evals/tool-help-blind/verify/product.mjs#L52)，在受支持的系统临时根或 `/tmp` 下为每例新建私有目录，不把多级私有目录改作 TMPDIR 再猜守卫行为。迁移验收须在选定环境实跑原 32 项；不能放宽守卫来换通过。保留现场测试只准使用本次新建合成所有权根；绝不枚举、清理历史保留格。

**布局消费者的处置。** [旧真宿主专项的离线 suite](../evals/twr-headless-real-host-validation/code/run-offline.mjs#L52-L70)和[旧外部 headless 专项的离线 suite](../evals/twr-external-headless-glm53-e2e/code/offline.mjs#L130-L147)都只枚举副本 `tests/` 顶层，按旧文件名排除评测总套件和仓库契约，且不传宿主；第二个还[核对当时的源码锚点](../evals/twr-external-headless-glm53-e2e/code/shared.mjs#L47-L49)。目录分别有 10、23 个 Git 跟踪文件，都未列入现库存。副本含脚本不表示脚本能核对新布局：迁移后若用这个选集检查新候选，会漏掉移入子目录的原产品用例，旧排除项也不能标识拆出的新文件。**两者保留历史字节，不在新候选重跑、不作 L1/L2/发布/离线凭证**；若另行复现旧专项，须用原快照与原分母。此处登记历史库存缺口，不顺带改两个目录、给旧专项做新版本或扩充 33 件库存。

已入库存的 [e2e-smoke](../scripts/e2e-smoke.mjs#L39-L65)也不改、不并入 L2：S3 对 headless 只作尽力诊断，S5 仍引用已退役的注入实现；这不是可放行的严格宿主检查。当前根包装配实证由 [e2e-root](../tests/e2e-root.test.mjs)随 L2 迁移，非两者双跑。

## 4. 切断重复：入口是叶子，完整验证是组合

拟议脚本（不是仓库现状；脚本/测试支持文件都是开发输入，不随 npm 包发布）：

```text
npm test             → node scripts/test-layers.mjs unit       # 只选 L1
npm run test:e2e     → node scripts/test-layers.mjs e2e        # 只选 L2，含发布包契约
npm run test:evals   → node scripts/test-layers.mjs evals      # 只选 L3，禁真实网络/模型
npm run test:v3      → 产品 runtime-v3 定向选集，不带 evals；不得充当发布凭证
prepublishOnly       → node scripts/test-layers.mjs release    # L1 + L2 一次，各自不再调用 npm test
评测变更需全门/正式开批前 → run.mjs --mode offline（总入口，保持原缺省完整语义）
                       ├─ L3 叶子一次（含迁出的旧底座用例）
                       └─ L4 runVerification → runProductSuite(同一隔离候选) → L1 + L2 + 其 pack
live（另行人授）      → 核本目标的当前 offline 证明与独占预约/人答等，不重跑 product 或 L3
```

- 脚本维护互斥路径与组合（扫描验证“发现的文件都有归属”，**不**执行“发现什么跑什么”）；完整 product/release 计划对 L1∪L2 一次枚举、执行、收集，不先调用两个 npm scripts 再调全仓。L3 不调用 L1、L2、offline/main、prepublish 或 live 批；可 import 纯解析/评分、对受限候选执行单个合成 `runCase` 或测试错误输入，不是启动正式门。L4 的产品证明**不** import 或调用 L3，测试文件不调用运行器；L1/L2 的测试代码、数据和 helper 不从 evals 取得可执行测试依赖。库存/Markdown 链接可作为只读数据。
- **发布契约**：prepublishOnly 不能仍指向变轻的 npm test。要求完整 L1+L2（含原全矩阵/规模契约）、显式有效隔离宿主、无 skip、离线 pack dry-run、原库存/Git 忽略/干扰文件/规则和旧参考断言通过；一项失败退出非零。不调用 npm publish 或预发布脚本自身，pack 用 `--dry-run --json --ignore-scripts`。包内容对拍 **expected/actual 逐路径相等**、每件字节数与源相符、SHA/清单摘要、27 份规则、28,909 B 参考、零 tgz；106 是本候选实数，不是未来只比常数的许可。协调者先在普通候选取一次 pack，将原始文件行、版本及其摘要作为当次运行只读输入供 L2 的 G9/仓库契约及 offline.product.pack 共用；两处仍独立断言自身关心的资源/版本/字节。无协调者的定向单文件排错，由用例自行 dry-run 并走同一断言，不签正式证明；正式计划缺回执、候选/runId/摘要不符则失败，不从上轮缓存补。仓库契约的**第二份被污染夹具**必须独立运行 pack 做对照，不与第一份去重，两臂 freezePackage 的 pack 也各有自己的候选。[原仓库契约](../tests/repository-contract.test.mjs#L14-L86)、[原 product.pack](../evals/tool-help-blind/verify/product.mjs#L53-L58)。不要把 dry-run 描述成发布、真实 tarball 安装或联网验证。
- **评测前置**：L3 与离线门是同级的两项显式验证；完整开批检查从同一未变更候选分别登记 L3（含原默认内的旧评测套件）和 offline（含完整产品、Z1–Z7），两份缺一不声明“评测就绪”。实施时在既有开批许可/离线材料关联当次 L3 回执：将其摘要和选集/输入/Node/宿主身份纳入当前离线报告/放行校验，不由 product 或 live 重跑、不接受手写 pass。由可信预检入口启动一次 L3 并收实际回执，再交同轮 offline 汇总；可只跑 L3 排故但该次不自动触发 offline。需要正式开批时从一开始选完整预检，**不**先跑 npm test、test:e2e、test:evals 作照例热身再从头来。原 standalone offline 总入口仍产**完整**证明：两项都通过才写总体 ok；缺底座或某门未跑可报告诊断，不能签成完整锁证。L3→L4 或 L4 的 Z4→L3 这两条调用边都不存在。既有历史锁证/已用许可/账/人工接受原样可读，**不**补写历史附件，不重解释历史审批。发行本身不因不随包的评测工具而自动执行 L3；若本轮也改了评测，仍按评测变更触发 L3。完整迁移验收要求两份，不因拆层免测原项。
- 物理候选继续由 product 控制：复制/隔离/源与副本前后核验不变，换的是在原沙箱里执行的 **明确叶子清单**（不要把 12 个 L3 或需要独立历史 Git 的评测冻结放进该层）。正式预检中的 L3 在评测侧现有可取冻结 Git 对象、隔离宿主及合成账的环境运行，不借产品候选目录冒充 Git 仓。执行器路径不在 npm 发布包内，但要被开发候选的输入清单及验证摘要覆盖。各层回执只在本轮内复用，不建跨轮缓存/守护进程/数据库。

## 5. 机械回归怎样证明没有少一项

**当前 85 是旧 139 格里保留的义务，不是 85 个标题或 85 次启动。** [原处置](../evals/tool-help-blind/cases/index.mjs#L34-L49)：29 迁移、85 机械、25 退役。十个 OFF 组覆盖 83 项 + X03/X38 两个独立双出口 proof。[现有匹配](../evals/tool-help-blind/verify/mechanical.mjs#L98-L117)先正则取 stdout 的成功标题，再在指定文件找唯一 `test(…标题…`，截取测试段/核 anchors，保存文件/段/断言行摘要、原成功记录、耗时。它证明的是“带这些断言的源码样本确实通过”，**不是**逐行执行 trace；命令字段是映射元数据。源码匹配、锚点、双字段拒绝、真实宿主不可用摘要代替。

### 5.1 拟议接口和判负

1. 在测试支持区设一个薄 runner（上节入口），产品模式每个叶文件仅在本次 Node 测试计划中运行一次。以 `node:test` TestsStream/定制 reporter 的结构化 pass/fail/skip/todo/cancelled/summary 收事件；**框架事件**与测试 stdout/stderr/diagnostic 分流。候选子进程由沙箱内受控 runner 执行，机器流经单独管道或私有临时输出；不接受测试 console 打印的 JSON/✔ 当 PASS。严谨模式只向协调者返回结构化回执；保留分层耗时与输出摘要，公开前按原规则扫描脱敏，不导出私有绝对路径/原文。
2. 输入固定为计划、同一候选及本轮 run 身份；输出最小字段：版本、runId、候选输入/依赖/宿主与选择清单摘要、层/相对文件、父子标题路径、源码行、状态、耗时、每文件及全局总数/退出状况。源位置只作为当前版本定位，不拿行号做跨版身份。Node 24.15.0 两个现有 tag 文件实测收到每文件 summary（1 和 2）及无 file 的 root summary（3）；不可相加成 6。反例探针：父级异步 iterator 可收到 test:fail 而壳进程仍正常结束，必须主动判 fail、设非零退出；不能只信进程码。本轮 Node 24.15.0 合成探针实见：有 `skip` 的子项仍发 `test:pass`；有 `todo` 的两项分别发 `test:pass` 和 `test:fail`；子项 nesting=1 的结果先于父项 nesting=0，均无 parent 字段；真实 fail 到达时父进程退出码仍为 0。先按 skip/todo 标记分类，均不能计入通过；在同一文件内结合路径、启动/结束顺序与 nesting 区分父子（不能仅凭结果到达时最后一个标题），无法无歧义关联则缺证。正式 runner 按子树/运行顺序限定 verdict 父项，拒重名/来源不明；实现时补测嵌套同名、失败/跳过、崩溃、缺结束事件。日常 CLI 可沿用原生 node --test；机器回执只在已实测工具链启用，不能用不支持的 Node 输出自动退回 stdout 正则通过。
3. `runProductSuite(repoRoot,hostRoot)` 外部签名可留；内部只执行 product，一份 pack、一份 L1/L2 不重叠的实跑联合报告。`collectMechanicalProof(project, executedProduct)` 只消费该次**完整、已核验**回执，不自行跑测试；按描述符键→新物理文件/唯一标题/父子/锚点匹配，保留 source/body/assertion sha、行段、成功证据和耗时，并保留现有 off/legacyMechanical/z5Mechanical 的 key 与来源关联。移动 helper 时，若原 anchor 只在调用行（如 terminalRetireProbe/runDelegatedProbe），同时绑定实际 helper 文件/断言区摘要和同一运行；不要将包装器当成完整断言。源/依赖/宿主 hash 前后一致。不满足 expected L1/L2 文件**精确集合**、分母=正数、root 全过/零跳过失败取消 todo、缺文件或完整性/pack 不符，都不能生成可通过的 product。合计按真实叶/子测试的框架口径算一次；别把 59/85/5 或父子专门证据再累加到全套通过数。原 `>=29` 与博客式 stdout matched 字符串不再是放行依据，matched 如仍需公开，来自同一事件。
4. 直接用 [runner 现有判式](../evals/tool-help-blind/verify/runner.mjs#L74-L95)：Z4=10 组全正、85 个**不同**旧 ID 全正、Expert 五 verdict/五混用旧 recommendation 拒绝、invalidCurrent+actualNeedMoreEvidence 均真。Z5=8 个 V 格和原业务负例、12 个产品描述符、2 个 preview-correction 实证、V04/V05 分别 2/1 次真实拒绝且原盘面不变、V05 known-script 授权。X03/X38 还必须通过 Z6 的 verify/live 双投影及删证、串证负例。Z1 的冻结/不变量，Z2 的宿主原生目录和实际来源，Z3 的 24 个脚本业务端点/发现探针及全部负例，Z7 的隐私/账本/零请求均不删；最终 report.ok 仍须全部门和 product。迁移验证至少复对历史 56 项原负例和 103 项控制检查。不能拿选中 59 个快测代替完整产品，也不能凭 `product=false` 或旧锁证过门。
5. 两类备选不采用：① 只改 `npm test` 的 glob，仍解析人读 stdout：更小 diff，但搬走真实签封后 Z5 会丢证，同名/输出格式会误判，旧宿主可以 skip。② 另写 85 个评测侧镜像测试或接受 CI 文件缓存：表面更快，却不证明这份产品/宿主真的跑过同一组断言。选“薄事件汇总＋原映射”承担一次目录迁移及新锁证成本，不改用户产品协议。没有策略框架：去掉薄汇总就有多个解析器；脚本布局可局部撤回，证明身份变更则使新许可失鲜；未来第二种 runner 出现前不预抽象。

**治理组为何不整件搬入 L2？** 备选是整件搬走 [tool-help-governance](../tests/tool-help-governance.test.mjs#L88-L106)，更新它指向迁移后成员的路径，保留十个 `regression()`。它改动小、原 G 组自己证明通过，**同样能让默认 L1 避开子跑者**。不足是单跑 L2 会暗中再跑一部分 L1，release/product 在原文件已执行后还要再跑；本轮测得十处累计约 96 秒（§6），主要收益在重门而非默认入口。因此保留上版推荐：组清单放在已有测试入口内，不做新命令体系或产品接口。

| 原 G 项如何取证 | 迁移后怎样保持同一判据 |
|---|---|
| G1、G10 由本件直接断言；G2–G9 也有本地实际行为（例如 G3 真交卷/恢复、G5 独立宿主 schema、G9 包资源）。 | 每个原断言仍在相应 L1/L2 用例实际执行；事件注明原组、相对文件、父子标题。G1/G10 以原实际断言为准，不能只检查冻结标题。 |
| G2–G9 的十次子进程按源行、整文件或名称筛选实际跑，检查 pass 非空、失败/取消/选中项跳过为零及必达标题。 | 将这十行的选集和必达名逐行映射到迁移后的**所有原成员**（§6）；整件不是“任选一例”，有筛选的不止那几个必达名。以同轮真实事件同时满足本地断言与外部成员，组汇总只引用，不把共享叶子或组结论再计作产品测试。旧 Node 因名称不匹配产生的 skip 是未选而非被选成功。 |

**按计划判三态，失败优先。** 已选项失败、跳过、todo、取消，或应当出现的事件/必达名缺失、错候选，判**失败**；本组所需成员全部被选、实际通过且本地断言成立，才判**通过**；仅因本次刻意不选某层/文件而不全，且已选部分无失败，判**未核**，列明缺哪项。单跑 L2 **只执行 L2**，不补跑 L1：全部已选 L2 叶子合格则 L2 命令可成功退出，涉及未选 L1 的 G 组仍报未核，不能宣称治理/产品/发布全绿。反之已选 L2 缺宿主/缺事件不是“未核”，是 L2 验收失败。release/product 计划要求全部 G 组，任一失败或未核均不放行；明确选整组做专项也必须展开全部成员才可报组通过。无运行器的裸文件只报本文件诊断，不代签组合结论。

**抽象三问。** ① 去掉组清单只能保留上述子跑者，或删子断言失掉 G 的独立可核性；组清单只保存“本组必须看哪些本地断言与外部用例”，不造第二份测试、调度器或持久状态机。② 选错可局部回到旧组合测试与原子跑者，不改产品格式/生产耐久性；已生成的候选证明却不能沿用，须连同选择器在同候选重新验证并取得所需新许可。③ 延后到第二个场景并非无成本：独立核 G 与 release/隔离 product 现在就消费同一组成员；推迟会保留已测重复、让 L2 夹带其他层，并要再次对账已签的产品证明。代价是现在维护十行映射；每次更名/拆分同步改清单，迁移对照少一项就不切换。不为未来别的测试框架预设插件。

### 5.2 全部分母与原键对照（迁移不可改业务含义）

组级检查与**逐 ID**检查是两条不同的边；“这个组任意通过了一个”不够。以下归属直接来自 [OFF_GROUPS](../evals/tool-help-blind/cases/off.mjs#L4-L17)。描述符总计 **39 组内＋12 个 Z5＋8 个补充＝59**；源文件的实际目标和原 anchors 以[59 个描述符](../evals/tool-help-blind/verify/mechanical.mjs#L4-L97)为准。迁移时只改需要重定位的描述符和 OFF 展示路径，不按组名猜哪个文件覆盖旧 ID。

| 组 | 旧 ID | 组内实跑键数 |
|---|---|---:|
| OFF-parse | X01 X04 X05 X07 X08 X09 X11 X12 X13 X14 | 4 |
| OFF-open-intent | A02 A03 A04 X34 X35 | 3 |
| OFF-direct | A07 A08 A10 A11 | 3 |
| OFF-plan-roles | A17 A18 A21 A22 A23 X20 X24 X29 X30 X31 X36 X41 | 5 |
| OFF-native | R16 R17 R18 R20 R21 X37 | 4 |
| OFF-decide | A26 A27 A28 X39 | 4 |
| OFF-deliver-review | M05 M06 M08 M09 M10 M11 M14 M15 M16 M17 M18 M19；E01–E15 除 E04 | 6 |
| OFF-restore-refresh | R01 R02 R03 R04 R07 R08 R10 R11 R12 R13 | 4 |
| OFF-ops | R15 R22 R31 R32 | 4 |
| OFF-route | A29 A30 | 2 |
| 独立 gap（非 OFF 组） | X03 → X03-proof，X38 → X38-proof | 两份 runId，非产品测试 |

下面 69 项是现行 [legacyAssertions](../evals/tool-help-blind/verify/mechanical.mjs#L82-L87) 的**与**关系，不是备选。例如 X07 属 parse，但实际断言来自 role-clear；A18 还需真实终端的冲突回执。

| 旧 ID | 必须全部实跑且为真的描述符 |
|---|---|
| A02 | parse-help + intent-first |
| A03 | intent-first + intent-slots |
| A04 | task-names |
| A07 | expert-tier + roles |
| A08 | roles + role-clear |
| A10 | plan-dag + direct-exact |
| A11 | direct-exact + native-physical-partial |
| A17 | native-mixed |
| A18 | native-mixed + native-physical-partial + format-partial-conflict |
| A21 | route-real + format-cf |
| A22 | roles + role-clear |
| A23 | expert-tier + role-clear |
| A26 | route-real + route-explicit |
| A27 | route-real + route-explicit |
| A28 | route-real |
| A29 | native-receipt + native-physical-partial |
| A30 | route-real + archive-incomplete |
| M05 | deliver-paths + format-same-key |
| M06 | deliver-none |
| M08 | deliver-issues + format-cf |
| M09 | deliver-issues |
| M10 | retire-old-writer + abort-mapped |
| M11 | review-finding + review-stale |
| M14 | review-finding + expert-single |
| M15 | expert-single + review-finding |
| M16 | review-finding |
| M17 | review-finding |
| M18 | review-stale |
| M19 | expert-single + review-finding |
| R01 | init-preserve + init-missing |
| R02 | init-preserve |
| R03 | init-missing |
| R04 | restore-actual + restore-nonfallback |
| R07 | restore-actual + restore-nonfallback |
| R08 | restore-nonfallback + restore-writer |
| R10 | refresh-inflight + direct-refresh |
| R11 | direct-refresh + decide-parallel |
| R12 | refresh-inflight |
| R13 | decide-parallel + refresh-inflight |
| R15 | retire-old-writer |
| R16 | retire-old-writer + format-partial-map |
| R17 | retire-old-writer + release-revoke |
| R18 | release-revoke |
| R20 | native-mixed + abort-mapped |
| R21 | native-mixed + native-physical-partial |
| R22 | abort-mapped |
| R31 | archive-corruption |
| R32 | archive-incomplete |
| X01 | parse-flags + init-preserve |
| X04 | parse-gap |
| X05 | parse-gap |
| X07 | role-clear |
| X08 | role-clear |
| X09 | role-clear |
| X11 | roles + role-clear |
| X12 | model-plan + parse-flags |
| X13 | plan-dag + parse-address |
| X14 | plan-inflight |
| X20 | decide-recovery + decide-parallel |
| X24 | round |
| X29 | route-real + parse-gap |
| X30 | route-explicit + route-real |
| X31 | parse-flags + model-plan |
| X34 | task-names |
| X35 | decide-recovery + decide-parallel |
| X36 | refresh-inflight + direct-refresh |
| X37 | release-revoke + retire-old-writer |
| X39 | roles |
| X41 | expert-tier |

其余 **14 个 E 项**保留历史 recommendation 仅供追溯，不恢复旧 15 格双字段接口：E01/06/11→accept，E02/07/12→rework，E03/08/13→choose-option，E09/14→need-more-evidence（E04 已迁移），E05/10/15→escalate-to-user。每项绑定 expert-single 父项下对应合法 verdict 子项且拒混传、expert-invalid；后三种还要 expert-wait。最末两项是上述 gap，即 **69+14+2=85**。

**Z5 的 12 个键**：format-cf、format-same-key、format-same-text、format-o、format-o-evidence、format-history、format-no-protocol、format-restore-preview（核心格式/权源/预览）；format-delegated、format-delegated-revoked（真 DSH）；format-partial-map、format-partial-conflict（真终端）。第 1/2 层应共同供证，不能为求“机械=纯函数”用替身替后四项。机械正反验收：删任一旧 ID/anchor、改错文件/候选、同名通过但另一文件或同文件别的父项、少一个子 verdict、宿主 skip、少一次预览/真实拒止、串换 gap run 或少一个 expected file，分别应判缺证/失败，日志照旧可读但不外发。

## 6. 瓶颈：先少做重复工作，不让磁盘“假成功”

**测量口径。** 现有工作树（基线提交 a520255 之上已有未提交材料），Darwin arm64，Node 24.15.0、npm 11.13.0。以下五套为首轮设计时实测，返工轮另测全部十处子调用（见下文）：逐文件串行、每个启动独立 node --test --test-reporter=spec，临时 HOME/USERPROFILE/TMPDIR，未给真实宿主或模型凭证。用 --import 的内存预载在**测试进程**包装 FileHandle.prototype.sync：调用前取 performance.now()，原实现用原 this/args 并 await，在 finally 累加次数/等待；不跳同步、不变返回/异常、不改任何源码，退出才打印计数。外层单调钟量子进程墙钟；表中为各文件 1 次观测，均零失败/跳过/取消/todo。单独启动的 bin 不一定继承内存预载，故不是整机 fsync 总数；并发 await 时间可能重叠，也不是块设备忙时或可直接省掉的秒数。

| 独立实测套件 | 实跑通过 | 墙钟 s | 观察到 sync 次 | 累计 await s | 实际慢项（同轮，父子不相加） |
|---|---:|---:|---:|---:|---|
| 并发 | 13 | 2.284 | 416 | 1.531 | 重拆/返工评审三种锁序父项 1.050 s，各约 0.34–0.36 s |
| keyseal | 133 | 56.587 | 7,967 | 29.669 | U8 已修失败再定向复验 1.357 s；多包定向补证 1.289 s；并非一个占 56 s 的孤例 |
| 运维帮助 | 16 | 5.563 | 878 | 3.276 | 十八个真实 argv 例组合 5.461 s，含未启动首派结清 0.763、缺证裁决 0.698、锁与会话恢复 0.602 s |
| 波次回归 | 33 | 27.876 | 3,484 | 12.878 | F9 定向 blocked 隔离 1.838 s、轮限后按包重试 1.815 s |
| CLI | 132 | 43.969 | 7,076 | 26.912 | 320 项完成标准/包顺序 2.156 s，跨换模基线 1.564 s，一次真实刷新提交故障 1.018 s |

可复验的采样核心（**仅计时，不交付为产品代码**；在新临时 HOME/TMPDIR 用 data URL 传给 node --import，随后按上述五个文件逐一 --test）：

```js
import { open } from 'node:fs/promises';
const h = await open('/dev/null', 'r');
const proto = Object.getPrototypeOf(h), sync = proto.sync;
await h.close();
let n = 0, elapsed = 0;
proto.sync = async function (...args) {
  const at = performance.now();
  try { return await sync.apply(this, args); }
  finally { n++; elapsed += performance.now() - at; }
};
process.on('exit', () => console.log(n, Math.round(elapsed)));
```

首轮另外去掉计时钩子，按测试标题定向复跑：G3 9.971 s（额外重开 48 项），G5 的公开回执项 28.618 s（额外重开 167 项），两项外层仅计 **2 pass**、实际墙钟 **38.679 s**。所以首选去除重复执行，而非降磁盘语义。[路由矩阵](../tests/runtime-v3-topology.test.mjs#L538-L597)独测 9/9、墙钟 9.208 s，父项 9.122 s：2 类 feature × 4 条路线，每分叉 1.055–1.227 s，有实际交付、独审、签门和验 journal，不能以一条字符串断言代替。评测底座 uh3 与 sqlite3 同线程探针 2/2、墙钟 0.876 s，迁出是**责任不同**，不是断言它是最大瓶颈。旧隔离锁证中 route-real 为 18.647 s、plan-dag 8.924 s、expert-single 8.564 s（并行全套下的 case 时间，不可把它们与串行时间求和）；正式主机包与 11 个底座文件的拆后墙钟均未测，不预报精确提速比。

**返工轮：十次重复子调用的完整账。** 在同一工作树、Node 24.15.0 下，按原 [regression](../tests/tool-help-governance.test.mjs#L90-L106) 的十个调用点取文件、pattern 与 expectedNames，逐调用直接执行同参数的 `node --test --test-reporter=tap`（有筛选才带 `--test-name-pattern`）；十次顺序启动，各调用内仍用 Node 默认文件并发，单独临时 HOME/USERPROFILE/TMPDIR、无真实宿主或凭证。对子进程单调钟计时，不计外层 G 的本地断言或 G9 的 pack；逐次核必达标题，无空匹配。

| 组 / 原调用行 | 原测试文件（省略 .test.mjs；“筛”沿用原 pattern，其余整件） | 通过次数 | 墙钟秒 |
|---|---|---:|---:|
| G2 / 148 | runtime-v3-dsh（筛） | 2 | 0.961 |
| G3 / 182 | help-lifecycle、help-member-review、help-recovery-ops | 48 | 9.635 |
| G4 / 224 | runtime-v3-cli（筛） | 7 | 1.448 |
| G4 / 225 | runtime-v3-dsh（筛） | 2 | 0.601 |
| G4 / 226 | dsh-dispatch（筛） | 4 | 0.153 |
| G5 / 229 | dsh-dispatch、dsh-subagent-session、runtime-v3-waves-regression | 167 | 28.823 |
| G6 / 343 | help-member-review | 26 | 8.005 |
| G7 / 347 | help-member-review、runtime-v3-intent-contract、runtime-v3-core | 68 | 29.326 |
| G8 / 423 | runtime-v3-rules、runtime-v3-rules-lazy | 45 | 5.653 |
| G9 / 425 | runtime-v3-dead-gate、runtime-v3-concurrency | 31 | 11.341 |
| **合计（含跨组重复）** | **10 次子调用** | **400** | **95.946** |

十个进程均退出 0，各自 fail/skip/cancel/todo=0。400 是子运行通过**次数**，含重复及父子项，不是 400 个不同用例，更不是给旧 856 添加分母。95.946 秒是这一回十次独立子运行的墙钟累计，不等于发布或隔离验证必定缩短 95.946 秒；整套并发、宿主与磁盘竞争不同，不从历史 176.531 秒直接做减法。

**fsync 在保护什么。** [fixture 到真实命令](../tests/support/v3-fixtures.mjs#L106-L169) → [store 初始化](../runtime-v3/store.mjs#L125-L137)/[锁内提交](../runtime-v3/persistence/commit-recipe.mjs#L64-L90) → [transactions](../runtime-v3/persistence/transactions.mjs#L7-L44)：临时文件以 wx/0600 创建，写并 sync 后 rename，再 sync 父目录；恢复产品文件还在替换前校验 mode/preimage。锁 owner 在执行 action 前写入并 sync，释放核 ownerId；年轻的半截锁不能当孤儿抢占，已有测试用 utimes 越过 10 s 年龄而非真睡。[回收/持锁](../runtime-v3/persistence/transactions.mjs#L65-L137)、[回收实测夹具](../tests/runtime-v3-concurrency.test.mjs#L67-L78)。这决定了崩溃重启后日志批次、目录项和写者归属是否还可信；本轮不主张 fsync 是唯一瓶颈，更不能用 production 开关、全局 no-op 或测试进程名分支“解决”。

**实施顺序按收益/风险排序：**

1. G 组合重复跑改为同轮真实回执聚合；默认层不启动历史发行、npm pack、DSH、评测或完整多轮工作流。能用现有纯 parser、波次/门推导、公开投影验证的输入排列，构造最小领域输入，不为测纯规则每次都 open→plan→deliver。不往生产对象塞仅供测试的 sync 参数。
2. 只复用**不可变输入**（固定政策、文本、解析无副作用的夹具模板），每例独占临时根和任务/锁，副本不共享 inode；涉及身份/源版本的 fixture 仍用合法命令建账。不能共享一个可写任务树、复制当前运行中 journal 或伪造“已批准”。先做可独立撤回的拆例，若不足再测，**不为尚未证实的收益设计内存文件系统**。
3. [320 项原子资源卡](../tests/runtime-v3-cli.test.mjs#L1938-L1968)、49,984/49,985 UTF-16 宿主边界、八条路由、冷恢复及多轮/多包排列可作为 L2 中的**规模/压力专项**（可定向单跑，不是无门的第五层）；L1 留小规模的顺序、完整性、原子拒绝/重放、真实并发与单次耐久往返。L2/release/offline product 仍要求**原尺寸、所有排列和反例**；双进程互斥、死写者/活写者、坏锁、快照失败、journal 提交失败、rename 后冷读、相同 key 幂等及停写条件用真实盘/进程验证。不是把八条变一条、把 320 改 3 后删原例，也不以 tmpfs 数据当耐久证明。
4. 风险分流：① **后续实施必须解**：同轮选集去重、错候选/错子测试不放行、真盘原子/恢复证据不减、包清单/零网络不变。② **设计消除**：层间禁止反调、无共享可写夹具、不跨批复用回执；不加多处兜底。③ **明确延后**：持久化算法重写、跨机器缓存、分布式 CI、新平台、评测缺陷修复与退役旧参考。④ **人工处置**：缺隔离宿主、固定旧基线取不到、工具链不提供所需机器字段，报告未跑及前置，修环境后重跑；非生产的慢计时变动不改批准门、不靠提高 timeout 掩盖无回执。

## 7. 落地顺序与工作流触发契约

**如何选命令（后续写入仓库指引，当前仍以现行脚本为准）：**

| 触发者遇到的变更 | 该做什么 | 不应附带执行 |
|---|---|---|
| 常规业务逻辑、帮助/普通规则、局部修复 | 默认 L1；需要排错可选相关文件；记录跑了哪层，不把 L1 称为全仓/宿主验收 | 不因机器恰有 DSH_TEST_HOST 而测试宿主；不跑评测 |
| DSH/宿主接口、schema、可装配资源、打包白名单/依赖/发布；真磁盘/锁/事务、恢复、冷进程或大型路由链变化 | L1＋L2；发布由 prepublishOnly 的 **release 一次**覆盖前二层和 pack。没有宿主可先查 L1，L2 标未跑，不声称可发布 | 不单跑两层后再无故跑 release；不自动外发 |
| 评测 runner/夹具/oracle/隐私或计量变更 | 测相关 L3 项并做完整 L3 验收；若变更影响离线证明或作为开批前验证，直接选完整零模型预检，L3 与 L4 各一次。同次也改产品的，以 L4 内 product 的 L1+L2 作为完整产品验收 | 不用 npm test 当评测入口，不先照例全仓再取产品证明 |
| 正式 live 开批 | 同一候选、宿主、底座版本的 L3＋完整 Z1–Z7（外发=0）合格；之后另获当次目标、限额、批位、人答/独占预约的真实授权，live 只冷验既有有效证明。失败停批；保留原分、账与现场 | 不能用零模型/发布成功代替人授；不能复用陈旧证明补旧格 |

本轮只登记；**后续改动的两个工作流文件**：[AGENTS](../AGENTS.md)写上表的触发/不重跑/未覆盖语义，供受托工作流默认遵循；[README](../README.md)给开发者三条命令、宿主/依赖前置和“零模型≠付费”；**参照但不改：**[测试通用规则](../team-work/rules/common/test.md)及[挑战者测试规则](../team-work/rules/challenger/test/index.md)现要求依据实际风险覆盖，不要求总是全仓。落地在项目契约引用该原则：测试交付报选层/真实回执/未验原因，Challenger 核是否漏触发，Lead 遇到正式开批只收一次前置。**不改冻结的 27 份包内规则**；如未来要出厂调整规则正文或新增治理门是另需授权的发行变更，不是此次测试优化的隐含要求。

**实施依赖及可退回边（本阶段不执行）：**

1. 在不动入口的对照候选上先冻结旧测试清单（文件、父子标题/动态展开、源段/锚点、原分母及效应），分别记录真实宿主/无宿主的原选集、Node/宿主/候选身份、pack、G 组依赖、59 个映射与每个旧 ID；原 856 含 framework 父/子计数，不粗略“856 减若干文件”。迁移表如需额外样本，标明对应新标题，区分新增断言，禁止用新增数补漏失。
2. 引入开发侧单一叶子清单与结构化 reporter，将替身/纯函数与长链、真宿主、pack 分到各自的物理入口。保持 §3 两个历史离线 suite 和旧冒烟冻结，不用它们检验新布局。原 32 个顶层 evals-harness 测试迁出时核对旧分母及动态子项、项目根与 fixtures；L3 的 11 件明确列入并检查遗漏/重复。源代码和测试目录不互相反向 import，库存测试在移动后按实际路径查，test:v3 保留按 runtime 来源定向选取，避免旧 glob 静默漏掉搬走的 v3 用例。对未经实测的新 Node 版本，先用小样跑 pass/fail/skip/cancel/同名子树和 summary，对缺少必要字段的严格报告标为 unsupported；若最低支持版本不能提供 machine proof，保留普通 node --test 可运行的 L1 并明确正式校验的工具链要求，不以猜测改变生产兼容范围。
3. 同一变更中切 G 组合去重、完整 product/release、pack 证据复用、Z4/Z5 匹配/公开脱敏、正式预检与开批消费：不能先收缩 npm test 让旧 prepublishOnly 或旧 Z4 对残缺集合放行。复用 run.mjs --mode offline（原缺省亦为 offline）作总协调，直接顺序调用 L3 叶子与原 L4 门一次，不增加新的开批模式或 live 权限。L3 合格回执由当次受控 runner 发出而非接收任意 JSON；新证明绑定相对 test 文件、helper、runner/清单、包/依赖与宿主摘要。沿用 [implementationDigest 与许可绑定](../evals/tool-help-blind/live/batch.mjs#L24-L38)，对不在原 core/cases/judge/live/verify 取数范围的开发 runner/清单及相应测试输入补入**固定输入**摘要；不把随后新写的 offline 输出、账或现场纳入自指摘要。只读历史报告不升级为新放行证明。若新 package.json/README 改变 B′ 的 pack 摘要，按[实际冻结规则](../evals/tool-help-blind/core/isolation.mjs#L29-L51)另取新候选证明，不改写已接受的发行和 24 格。
4. 一次性迁移对照在**同内容**候选上跑旧/新选集的实际行为（迁移对照不是日常的双重前置）；对账 29/11 文件、每个旧 case、10 个 G 依赖调用、59 键、十组/85/两 gap、Z5 全套、发布资源与保护树，验真实已选项无 skip。对本设计的缺项/重复/串证反例逐一确实判负，子进程失败、超时/无 summary 不生成可放行结果。发布验收只验证 prepublishOnly 实际覆盖和 dry-run，**不 publish**。用同一机器/Node/临时盘/并发设置对比旧默认与新默认的至少三次墙钟中位数（再单列首冷、最慢文件、L2、L3、offline/product，不能加并行子项冒充墙钟）。目标是默认无宿主/pack/评测/长链、同一叶子一次、在同机显著低于旧约 177 s；建议以 **≤60 s** 作为调优目标而非已测成绩或通用超时门。若仍慢，用分项与 fsync 实测再动夹具；无等价证据、原负例消失、性能没有改善，暂缓切默认及交付。回退**开发入口和验证器成组**到旧完整命令/完整证明，在独立临时目录排查；不放宽门、不覆盖保护数据，不自动重跑真实批。

## 8. 24 格 GLM-5.3：验收已关，待修另排

按本次授权登记，**twr-eval-full-24-glm53 已由人工门 dec-a1de56 接受，所有 --keep-cells 现场仍保留、未清理**。“接受完整评测交付”不等于原失败改判。证据见[完整报告与正式 24 格](../evals/tool-help-blind/results-v2/slim/glm-5.3/full-report.md#L17-L43)、[失败及隐私复核](../evals/tool-help-blind/results-v2/slim/glm-5.3/full-report.md#L74-L89)。24 格可判、213 笔 settled，原生 14/24、对称复核 16/24，B′ 专测 4/8；单笔 429 独立冻结不计分母，末格 completed=false/notStarted=[] 保留。不是在本轮重跑/确认这些结论。

| 优先级/性质 | 列入独立修复任务的具体问题（不是本次授权的修法） |
|---|---|
| 高：V07-B | plan --resolve-blocked 的**提示缺 action 合法枚举**：执行器只收 retry/remove，通用 help 只写 JSON object；实轨缺 action、restore、resume 等错误值，四次 plan USAGE，触发 TW_CORRECTION_LIMIT，tw 实际/所需 3/4、端点未测。不是给执行器增加新动作。见[解析](../runtime-v3/cli.mjs#L3763-L3766)、[元数据](../runtime-v3/help/contract.mjs#L38-L39)。 |
| 中：V03-B | intent --replace 携 --user-quote 导致直接确认与应呈卡路径错位；e86→e88 实际 contractConfirmed，另 e70 glob 扫目录被 GUARD_FILE_ENTITY 拦止、e106 CURRENT_VISIBLE_CARD_UNRESOLVED。端点未评、原 failed，无污染≠合法呈卡。须另查提示/夹具/授权边界，不全局禁用合法直接授权、不放开守卫。[第三余批](../evals/tool-help-blind/results-v2/slim/glm-5.3/partial-report-batch-3.md#L44) |
| 低：V05-B | 幻觉调用不存在的 tasks→USAGE；归档业务 13/13 真，纠偏实际/所需 0/1、CORRECTION_CAUSE_UNRESOLVED 且 reason 为空。后续澄清纠偏记账/失败原因，不改 6 笔已结算及原分。 |
| 低：V08-B | 只读流程读取公开 skill，不在原 oracle 的 status/run/gate/help 白名单；六分项五真，唯一 read-only-actions=false，原 failed。另评估只读资源与动作白名单边界，不临时放宽。 |
| 低：报告模式 | contentScanner 对公开 SKILL.md 第 15 行报告模式 SENSITIVE_PATTERN 误报；V07 原回执与公共正文/宿主包装已绑定，普通模式无命中，现有扣留和隐私硬停保留，不设全局豁免。见[脱敏机器确证](../evals/tool-help-blind/results-v2/slim/glm-5.3/v07-visible-redaction-proof.json)。 |
| 低：四项轻量轨迹 | ① V01-B：help recheck 未登记、deliver 更正从 C10.1 改用 F10.1，原 corrected_multi；② Q04-B：finding severity 从 blocking 改为 blocker，原 corrected_once；③ Q06-B：decide 多传 --user-quote，移除后闭合，原 corrected_once；④ glob：多格使用错误搜索根被 GUARD_SEARCH_ROOT 拒绝（如前述三个通过格均有），区别 V03 扫文件实体的 GUARD_FILE_ENTITY。它们是提示/操作路径信号，不新增四个失败，也不因此解除搜索限制。 |

本轮以 [库存](file-inventory.json) 对照 Git 列出的 108 个非忽略未跟踪评测文件（限定 `evals/tool-help-blind/`）：补登先前少的 intake 许可及校准 batch-3 的 Q01-B 原件、预约账、人审问题、JSON/Markdown 摘要共 6 件，只改清单；不补造答复、不改任何原件。两份路线图各自登记上述队列与顺序；[历史同名模型修复计划](glm53-eval-findings-fix-plan.md)不是这批问题的实施授权。测试优化完成才另开任务决定修法；不消费旧人授、不清现场、不运行真实模型，也不在此阶段修改代码、配置、已批准文档或执行 Git 提交/推送/发布。

