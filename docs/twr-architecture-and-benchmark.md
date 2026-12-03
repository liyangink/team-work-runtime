# 1/6 成本追平顶尖模型：多Agent协作引擎开发实战

![TWR 房间与门：从多智能体无序噪音到确定性研发流水线](assets/article/00-hero-cover.png)

> **写在前面**：平时用 AI 写代码，几乎躲不开“**能力—沟通—价格**”不可能三角：顶配全能烧不起，工程模型满屏“黑话”，善沟通的扛重码又偏弱。
>
> 2026 年 11 月，Google Research 公开了 [`/boost`](https://antigravity.google/docs/boost) 与 [`/teamwork`](https://research.google/blog/advancing-science-engineering-with-antigravitys-teamwork-feature/) 架构，标题直指核心——“**Stop AI agents grading their own homework（停止让 AI 批改自己的作业）**”。其“干净独立审查 + 独占写权限 + 外部证伪”思路，与我半年来在开源项目 **[TWR（`team-work-runtime`）](https://github.com/liyangink/team-work-runtime)** 中独立演化出的架构几乎一致。本文将复盘 TWR 的三代演进、内核设计与 **[135 次实测](workflow-evaluation-report.md)**，看它如何以 1/6 成本拿下 99.3 分，并靠工位分工打破上述不可能三角。

---

## 一、从“天价单模型”到“群聊救火队员”：我为什么放弃用长提示词管团队？

我做 TWR 的初衷，既不是为了发论文，也不是为了刷榜单，而是被日常研发里的一连串实际问题一步步推出来的。回顾过去一年，大体走过了四个阶段：

### 第一阶段：单模型的“算力账单”与“自省盲区”

最早我只用顶级旗舰模型写代码。上限确实高，但两个问题很快让人吃不消：一是**成本太高**，跑几个复杂仓库任务一天几十美金就没了；二是**单轮交付的准确率还是不够稳**，面对跨文件、长链条改动时经常漏掉边界或引入隐蔽缺陷。

那换性价比高的轻量模型，让它在写完后“多轮自我检查”行不行？试下来反而更糟：**同一个模型自己审自己，很难跳出原本的思维盲区**；一旦催着它“再仔细查一遍”，它往往开始自我怀疑，把第一轮明明写对的代码改出更多新 Bug。

### 第二阶段：在现成多 Agent 团队工具里当“救火队员”

单模型走不通，我开始尝试现成的多智能体团队工具——从 **[OMO（oh-my-openagent）](https://github.com/code-yeongyu/oh-my-openagent) 4.x 的 Team Mode**，到 **Claude 的团队模式**。本以为拉起几个高性价比模型分工协作就能省心不少，真跑进复杂项目却状况不断：

- 缺乏硬性的写边界隔离，两个 Agent 经常同时改同一个文件，互相覆盖；
- 群聊消息越滚越长，成员之间各执一词、互相客套或揪着细节打转，迟迟收敛不了；
- 聊到后面，最初的需求约束被淹没在几万字的对话噪音里，整个团队顺着跑偏的方向一路狂奔；
- 更让人头疼的是超时、工具报错和意外中断，流程动不动就卡死在半路。那段时间我几乎成了“**专职救火队员**”——每天忙着人工介入纠偏、收拾写乱的工作区，一遍遍手动把卡住的会话重新拉起来。

### 第三阶段：长 Skill 的局限——“换模型就失灵，跑久了也会漏”

为了不当救火队员，我把希望寄托在“把提示词和规矩写到极致”上（即后文提到的 **v1 长 Skill 版**）。今年年初，我还专门写过一篇《让价格友好的模型组队：OMO 4.x Team Mode 的低成本探索》，想靠一套严密的长 Skill 把交接格式和审查纪律框死。

但实际用下来依然有两个死结：**不同模型对长指令的理解偏差很大**，好不容易为 A 模型调顺的规矩，换个模型就漏格式或卡死；**哪怕用同一个模型，一旦任务变长、上下文被塞满，注意力就会被稀释**，最后照样忘掉最初的契约、漏步甚至中途停掉。

### 第四阶段：思路转向——从“赌模型自觉”到 Harness 工程

一连串的挫折让我彻底想明白：**靠几千字的自然语言提示词（Skill）去指望多个概率性模型自觉遵守纪律，在工程上并不可靠。**

我真正需要的不是把提示词写得更长，而是引入 **Harness 工程**（正如 OpenAI 在 [Harness Engineering](https://openai.com/index/harness-engineering/) / [Agents SDK](https://github.com/openai/openai-agents-python)、Anthropic 在 [Building Effective Agents](https://www.anthropic.com/research/building-effective-agents) / [长程 Harness 设计](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) 中所强调的工程护栏思路）——给团队搭一套**确定性的运行时（Runtime）**。就像给赛马套上缰绳和赛道：在具体干活的阶段内部，依然保留模型探索代码、调用工具的自由度；但涉及**谁能改哪几个文件、什么条件才算合格交卷、由谁在怎样的上下文里独立审查、何时允许跨过阶段门槛**这些关键节点，必须收归代码引擎做硬约束。

这就是我独立设计和开发 **[TWR（`team-work-runtime`）](https://github.com/liyangink/team-work-runtime)** 的真实起点。

---

## 二、与 Google 11 月新架构的隔空共鸣：TWR 到底是什么？

经过几轮推倒重来后，TWR 终于稳定成型。恰在此时（2026 年 11 月），Google Research 公开了他们在 Antigravity 中研发的 [`/boost`](https://antigravity.google/docs/boost)、`/swarm` 与 [`/teamwork` 多智能体体系](https://research.google/blog/advancing-science-engineering-with-antigravitys-teamwork-feature/)，并用它驱动 Gemini 4 系列模型完成了 180 万行 Lean 形式化数学证明、TPU 内核显存优化与微内核 Safe Rust 移植等高难度任务。

读完 Google 的技术拆解后，我发现他们总结出的几条核心做法，与我在 TWR 中独立摸索出的设计思路非常一致：

- Google 提出“**停止让 AI 批改自己的作业**”，要求审查角色必须在全新的干净上下文中独立核查，不继承原作者的推理过程；
- Google 将“**只读探索/审查者**”与“**独占文件写权限的执行者**”物理隔离，并引入编译器、测试套件等外部证伪器做客观核验。

不同之处在于，Google Antigravity 绑定在闭源高价的订阅生态与特定模型族上；而我想做的，是一套**开源、轻量、不锁死任何一家大模型、普通研发团队日常就能用得起**的工程引擎。

那么，**TWR 到底是什么？它是怎么运转的？**

简单来说，**TWR 是一个开源、核心引擎不依赖任何第三方运行库、平台无关的多智能体研发状态机与门禁运行时**（架构设计详见仓库的 [《TWR 运行模型》](team-work-runtime-model.md)）。它不再让一群 Agent 在同一个群聊里混战，而是把软件研发拆解为一个个带有硬性准出门禁的“**房间（阶段）**”。在主控的统一编排下，每个房间内按“**写手 + 独立审查 + 终裁专家**”的三级结构分工协作：

![图 1：TWR「房间与门」核心运转架构：三级异构对抗与确定性门禁](assets/article/01-rooms-and-gates.png)

*图 1：TWR「房间与门」核心运转架构——三级异构对抗与确定性门禁*

1. **主控（Lead）只做编排，不写业务代码**：负责把需求拆解成可写范围互不重叠的工作包，按波次派发推进，只在关键节点向人类汇报确认。
2. **写手（Owner）用轻快便宜的模型，独享写权限并“吃下所有脏活”**：翻找几十个文件、看报错堆栈、反复改码重试产生的海量工具噪音，全部留在写手自己的会话里消化。
3. **审查员（Challenger）用均衡的主力模型，在“干净的独立上下文”中挑刺**：审查员看不到写手改错时的折腾过程，只对照原始需求基线和最终落盘的代码成品找漏洞。
4. **专家（Expert）用高推理的强模型，只在门前“单波出动”**：平时写代码和常规初审不消耗专家算力；只在需要专家把关的阶段门禁前请专家出场一次，核验技术风险并驳回不必要的误报。
5. **所有状态落进本地 `.team-work/` 任务目录**：不靠提示词记忆，每次交卷都由命令行工具做同步检查并记录文件字节的 SHA-256 快照；同时在方案定型后与最终交付前设置两道人工门，凭制品与评审双指纹拍板——门禁不通过绝不流转。
6. **自主返工默认 3 轮封顶，超限需人类显式授权**：每个阶段内的“交付 ↔ 审查”自主循环默认最多只跑 **3 轮**，防止模型为了局部争议无限空转烧钱；一旦跑满 3 轮仍未达成一致，系统立刻暂停推进，把决策卡交由人类裁定——想继续追加轮次，必须获得用户的明确授权。

**这套架构的实际效果如何？**

先看一组我后来在 15 道真实开源项目难题上跑出的对比数据（详见 [《基准评测报告》](workflow-evaluation-report.md)）：**用“轻量写手 + 主力审查 + 专家终裁”组建的 TWR 标准团队，拿下了 99.3 分的综合均分，与得分 99.5 的旗舰单模型（Claude-Opus-5.5）几乎持平，而总花费只有旗舰单模型的 1/6（平均每题仅 $0.73）。**

为什么三个单价低得多的模型组合在一起，不仅没有重演群聊自由协作的“越聊越乱”，反而能逼近最昂贵的单模型天花板？答案就在 TWR 的**三大核心设计**里：

---

## 三、TWR 的三大核心设计：如何治好“乱写病”与“长程跑偏”？

把这套系统对照近年来学术界关于多智能体失效的研究（详细文献整理见仓库 [《多智能体研发工作流评估：业界案例与核心判断》](workflow-evaluation-research.md)），发现 TWR 的三项核心设计正好对应了多智能体协作里最常出事的三个环节：

### 核心设计一：Owner 隔离工具调用污染，下游只接“干净上下文”

写过长程编码 Agent 的人都会撞上一个两难困局——**单会话容易被噪音淹没，简单拆分多会话又容易各自跑偏**：

- **单会话的痛点：注意力被大量工具输出冲散**。Anthropic 在 **[《Effective Context Engineering for AI Agents》](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)** 中把模型的上下文比作一份有限的“注意力预算（Attention Budget）”——放进去的无关词元越多，每个细节分到的注意力就越少；Chroma 在 **[《Context Rot（上下文腐烂）》](https://research.trychroma.com/context-rot)** 中对 18 个主流模型的实测也印证了这一点：即便上下文长度远没达到窗口上限，只要中途混入过多无关信息，模型的检索与推理准确度就会明显下滑。写代码时，Agent 往往要连续翻找几十个文件、吞下成千上万行测试堆栈——真正决定改对与否的信号只占一成，剩下九成都是试错噪音。顶着这堆噪音去做自我复查，注意力早就被冲散了。
- **简单拆会话的痛点：各干各的，拼起来对不上**。如果为了清掉噪音而把任务拆给互不相通的子代理，又会踩中 Cognition 在 **[《Don't Build Multi-Agents》](https://cognition.ai/blog/dont-build-multi-agents)** 里用 *Flappy Bird* 举例说明的问题：把游戏拆成“背景”和“小鸟”分别交给两个子代理去写，结果两边都没对齐彼此的画风、碰撞边界和移动方式等前提约定，最后拼出来的成品根本没法配合工作。同时，Cognition 也提到过 Claude Code 子代理的另一个有效用法——**让子代理把大量查资料、摸索试错的过程留在它自己的会话里，别把这些噪音带回主线，只交回干净的结论。**

**TWR 把这两条经验合在了一起——“Owner 吞下工具污染，任务目录同步关键契约”：**

![图 2：脏活隔离与「上下文纯洁性」机制](assets/article/02-context-isolation.png)

*图 2：脏活隔离与「上下文纯洁性」——由 Owner 消化 90% 的工具调用污染，下游只看纯净成品*

1. **脏活全部关在 Owner 会话里**：几十次 `grep` 检索片段、编译报错、单测失败堆栈和反复试错轨迹，全由低单价的写手（Owner）在自己会话里独自消化；这些过程噪音**不会传给**审查员和专家。
2. **用本地任务目录对齐跨角色契约**：写手交卷时，只把最终落盘文件、测试证据登记进本地 `.team-work/` 目录；随后进入审查或终裁时，内核直接从任务目录里抽出“**原始意图与约束基线 + 阶段范围 + 最终文件快照**”递给下游（首次独立建话不带任何写手历史；后续复审也只续接自己的审查记录，不继承写手会话的试错过程）。

这样一来，TWR 既用低成本写手吃下了绝大部分工具污染，又靠任务目录的硬契约保住了上下游对齐，让主力审查员和专家始终站在高信噪比的上下文里，直接对照基线和成品抓问题。

### 核心设计二：Challenger 与 Expert 双视角审查——“专挑问题”配合“专家把关”

多项研究（[Huang et al.](https://arxiv.org/abs/2310.01798)、[Kamoi et al.](https://arxiv.org/abs/2406.01297)、[CRITIC](https://arxiv.org/abs/2305.11738)、[Self-Refine](https://arxiv.org/abs/2303.17651)）已经证明：没有外部验证信号时，大模型靠自省很难改对复杂 Bug，反而容易把原本正常的逻辑改坏。

但单独加一个挑错 Agent 也不够稳。OpenAI 在 **[CriticGPT（McAleese et al.，arXiv:2407.00215）](https://arxiv.org/abs/2407.00215)** 中发现，模型批评者确实能抓出更多真 Bug（高召回），但也极易**幻觉出不存在的假缺陷（误报）**；多智能体辩论研究（[Khan et al.](https://arxiv.org/abs/2402.06782) / [Smit et al.](https://arxiv.org/abs/2311.17371)）也指出，如果不限制辩论轮次，算力很快会失控。

因此，TWR 在审查端故意拉开了**两个完全不同的审查视角**，组成“高召回 → 高精度”的两级过滤：

- **Challenger（主力档 · 专挑问题的对抗视角）**：它只负责“找漏洞”——从需求基线、成本、边界条件和失败路径出发主动挑刺，尽量不放过潜在风险。为防止审查员误判把写手带偏，我也给写手留了“**带证据反驳权**”：确信自己没错时，可以直接拿出源码或测试结果反驳。
- **Expert（专家档 · 全局权衡的专家视角）**：昂贵的专家模型不参与前序写码与初审拉锯，只在需要专家把关的阶段门前单波介入。它从更高的架构与工程取舍视角做终裁：**真有隐患就支持打回返工；如果只是 Challenger 过度挑刺造成的假阳性误报，Expert 会直接驳回误报并拍板放行。** 内部拉锯严格封顶 **3 轮**，超限就停机交由人类拍板，绝不无限空转。

### 核心设计三：用确定性工具替换长篇 Skill——解决“换模型就崩”和“长程跑偏”

前面踩过的“换模型失灵、跑久漏步”，学界也有非常扎实的实证解释：UC Berkeley 的 **[MAST（NeurIPS 2025，arXiv:2503.13657）](https://arxiv.org/abs/2503.13657)**（[开源仓库](https://github.com/multi-agent-systems-failure-taxonomy/MAST)）分析了 7 个主流框架的 **1,642 条轨迹**，发现 **79% 的失败源于规范违背与协调失调**（步骤重复、推理与行动脱节、认不出终止条件）；Stanford 的 **[CooperBench（arXiv:2601.13295）](https://arxiv.org/abs/2601.13295)**（[Stanford HAI 报道](https://hai.stanford.edu/news/ai-coding-agents-fail-at-teamwork)）在 **652 个双智能体任务**中也测出双机自由协作成功率比单干**平均低 30%**——群聊消息淹没关键约束，成员对代码状态的预期极易失步。

**TWR 的解法很直接：把“流程怎么走、谁能改什么、算不算通过”这些硬纪律，从模型脑子里拿走，全部交给本地目录和命令行工具管起来。**

![图 3：传统长 Skill 模式 vs TWR 确定性工具底座对比](assets/article/02b-tool-vs-skill.png)

*图 3：传统长 Skill 模式与 TWR 确定性工具底座的职责对比*

具体到使用体验上，这套底座靠三条直觉简单的规矩把协作稳住了（运行模型设计见 [《TWR 运行模型》](team-work-runtime-model.md)）：

1. **成员只管手头活，不背流程状态**：写手和审查员不用记“现在第几步、下一轮找谁”，做完调用一次交卷命令即可——进度由运行时直接从任务目录重算，就算换新窗口接手也丢不了。
2. **终端报错即教程，新模型也能当场改对**：交卷命令本身就是同步质检台；一旦格式或路径不对，报错里会直接贴出原因与恢复命令，不再指望模型靠长 Skill 记忆猜规则。
3. **只认磁盘证据，不信口头声明**：嘴上说“改完了”没用，只有文件落盘快照、测试证据与独立评审全部就位，才放行过门（工具接口与门禁的底层机理将在第五章详细拆解）。

---

## 四、系统成型后的硬核考卷：15 题 × 9 组（135 次实测）全矩阵评测

系统架构跑通之后，我最想知道一个实实在在的答案：**多引入一层编排，到底值不值得？TWR 比起直接跑顶级单模型、或者不设门禁的自由多 Agent，真实差距在哪里？** 于是我搭了一套全隔离基准测评矩阵，跑完了 135 次独立对比实验（完整报告见 [《基准评测报告》](workflow-evaluation-report.md)）。

### 4.1 评测设计：15 道真仓库难题、断网防作弊、协调费全口径入账

为了不自欺欺人，这套评测把边界条件拉得很严：

1. **15 道真实开源仓库与工程难题**：选自主流工程基准（[Multi-SWE-bench](https://github.com/multi-swe-bench/multi-swe-bench)、[SWE-Lancer](https://arxiv.org/abs/2502.12115)、[DevBench / DevEval](https://github.com/open-compass/DevEval)、[SWR-Bench](https://arxiv.org/abs/2509.01494)）及治理边界专项，按难度分成常规 6 题、困难 6 题、超难 3 题，涵盖三类场景：
   - **代码实现与多特性协同（6 题）**：[Axios 多环境适配器重构](https://github.com/axios/axios/pull/5919)、[React Hook Form 双特性协同](https://huggingface.co/datasets/CooperBench/cooperbench-dataset/tree/main/react_hook_form_task/task153)、[Jinja2 模板加载器三特性并行扩展](https://huggingface.co/datasets/CooperBench/cooperbench-dataset/tree/main/pallets_jinja_task/task1621)、[StructFold 嵌套表格投影引擎](../evals/fixtures/devbench__nested_delimited_projection/PRD.md)、[ReadPulse 多格式阅读时长估算](../evals/fixtures/devbench__multiformat_reading_estimator/PRD.md)，以及超难题 [分布式三方事务缓存流水线](../evals/fixtures/uh3_cooperbench__three_way_tx_cache_pipeline/SPEC.md)；
   - **架构方案选优与深层竞态（5 题）**：[多层模态框与路由切换竞态](../evals/fixtures/swelancer_mgr__modal_nav_race/ISSUE_AND_PROPOSALS.md)、[分步表单草稿状态一致性](../evals/fixtures/swelancer_mgr__draft_state_commit/ISSUE_AND_PROPOSALS.md)、[前后端地址校验统一](../evals/fixtures/swelancer_mgr__email_validator_unification/ISSUE_AND_PROPOSALS.md)，以及两道超难题——[离线乐观删除重连复活回滚](../evals/fixtures/uh1_swelancer__offline_optimistic_reappear/ISSUE_AND_PROPOSALS.md) 与 [跨层浮层点击穿透路由](../evals/fixtures/uh2_swelancer__popover_backdrop_event_routing/ISSUE_AND_PROPOSALS.md)；
   - **代码/方案缺陷审查与治理边界（4 题）**：[Django Admin Widget PR 审查](https://github.com/django/django/pull/18803)、[配置热更新方案审查](../evals/fixtures/dr-config-hotreload/docs/hotreload-design.md)、[范围冲突早停守卫边界](scope-dispute-pause-plan.md)，以及一道**完全没有缺陷的 [Astropy 干净 PR](https://github.com/astropy/astropy/pull/3824)**，专门检验模型会不会为了证明“自己干活了”而乱打回好代码。
2. **9 组阵营同台对照（共 135 次独立运行、195 份快照）**：
   - **4 支单模型对照组（均允许首答 + 2 轮标准自我反思）**：`DeepSeek-Flash`、`GLM-5.3`、`GPT-6.1-Sol`，以及作为上限参考的 `Claude-Opus-5.5`；
   - **1 支无门禁自由协作团队（Free-Team）**：配备与 TWR 标准组**完全一致的模型池**（主控 `Lead = GLM-5.3`，开放 `DeepSeek-Flash / GLM-5.3 / GPT-6.1-Sol` 由主控临场自由调度），但不加写边界互斥和阶段门禁；
   - **4 支 TWR 协作队（主控均为 `GLM-5.3`）**：`TWR (Flash + GLM-5.3 + Sol)` 标准组、`TWR (GLM-5.3 + GLM-5.3 + Sol)` 高配写手组、`TWR (Flash + Flash + Sol)` 审查降档组、`TWR (Flash + GLM-5.3)` 无专家极速组。
3. **断网隔离 + 协调费全算进账单**：
   沙箱底层直接切断网络并禁用远程 `git` 拉取与在线装包，只统计自然完赛的真实结果。算账口径也绝不藏拙：**TWR 组与 Free-Team 的费用不仅算所有干活成员，还把主控 Lead 拆包、决策、推门禁的每一分钱 Token 开销 100% 算了进去**。

### 4.2 全矩阵成绩单与帕累托前沿对比

| 实验组 | 常规 (6题) | 困难 (6题) | 超难 (3题) | 代码实现 | 架构竞态 | 缺陷审查 | **15 题总均分** | **15 题总成本（含 Lead）** | 题均成本 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Opus-5.5（单模型三轮自省）** | **100.0** | 99.0 | **99.3** | **100.0** | **98.4** | **100.0** | **99.5** | $65.93 | $4.40 |
| **TWR 标准组（Flash + GLM-5.3 + Sol）** | **100.0** | **100.0** | 96.7 | **100.0** | 98.0 | **100.0** | **99.3** | **$10.97** | **$0.73** |
| **TWR 高配写手组（GLM-5.3 + GLM-5.3 + Sol）** | **100.0** | 97.0 | 94.7 | 98.0 | 95.6 | **100.0** | **97.7** | $20.39 | $1.36 |
| **GLM-5.3（单模型三轮自省）** | **100.0** | 96.3 | 94.7 | 97.3 | 95.6 | **100.0** | **97.5** | $14.75 | $0.98 |
| **TWR 审查降档组（Flash + Flash + Sol）** | **100.0** | 96.3 | 93.3 | 97.3 | 94.8 | **100.0** | **97.2** | $14.12 | $0.94 |
| **TWR 无专家极速组（Flash + GLM-5.3）** | 90.0 | 99.0 | 97.3 | **100.0** | 97.2 | 85.0 | **95.1** | **$6.32** | **$0.42** |
| **Free-Team（同池自由调度：Flash/GLM/Sol）** | 93.3 | 96.3 | 96.0 | 90.7 | 96.4 | **100.0** | **95.1** | $14.53 | $0.97 |
| **GPT-6.1-Sol（单模型三轮自省）** | 90.0 | 99.0 | 94.0 | **100.0** | 95.2 | 85.0 | **94.4** | $28.75 | $1.92 |
| **DeepSeek-Flash（单模型三轮自省）** | 78.3 | 98.2 | 94.7 | 87.5 | 95.6 | 85.0 | **89.5** | **$2.54** | **$0.17** |

![图 4：15 题 × 9 组（135 次实测）质量-成本帕累托前沿对比](assets/article/03-benchmark-matrix.png)

*图 4：15 题 × 9 组（135 次实测）质量-成本帕累托前沿（Pareto Frontier）——TWR 标准组位于拐点最优甜点*

把数据投射到**质量-成本帕累托前沿**（Pareto Frontier）上，各阵营的位置一目了然：

- **TWR 撑起了整条高效前沿的“左肩拐点”**：`DeepSeek-Flash`、`TWR (Flash + GLM-5.3)`、`TWR 标准组 (Flash + GLM-5.3 + Sol)` 和 `Opus-5.5` 构成了同预算下的最优能力前沿；而在 `TWR 标准组`（$10.97 / 99.3 分）之后，前沿瞬间进入平缓区——想要再往上多挤 0.2 分到 `Opus-5.5`（99.5 分），账单直接跳涨 6 倍（$65.93）。
- **在 6 道代码实现题上**：`TWR 标准组` 和 `TWR 无专家极速组` **第一轮交卷就拿满 100.0 分**；`Opus-5.5` 虽然终版也拉回 100.0，但首轮均分只有 **60.5 分**（靠后两轮高价续跑补齐，仅这 6 题就花掉题均 $4.29）。
- **在 5 道架构方案与竞态题上**：`Opus-5.5` 均分 98.4（题均 **$7.46**）；`TWR 标准组` 拿下 **98.0**（题均只花 **$1.11**），并在“多层模态框与路由切换竞态”一题拿下全场唯一的 **100 分**（其余各组均为 94 分）。
- **在 4 道缺陷审查题上**：凡是配有 `Sol` 专家终裁的 TWR 队伍全员 **100.0 满分**；没有专家终裁的 `TWR (Flash + GLM-5.3)`、以及单跑的 `Flash` 和 `Sol` 均停在 **85.0 分**。

### 4.3 实测跑出的五条核心结论

1. **“`Flash` 写 + `GLM-5.3` 审 + `Sol` 单波终裁”是帕累托最优甜点**
   把高单价的 `Sol` 只留在过门前的最后一道终裁位（绝大多数题目只请它出场 1 次），前面所有编码试错全由 `Flash` 扛下来，结果就是用 **1/6 的费用**（$10.97 vs $65.93，占全矩阵总支出的 6.2%，而 `Opus-5.5` 一组就花掉 37%），打出了几乎和旗舰单模型持平的 **99.3 分**。
2. **审查员绝不能降档成 `Flash`——省小钱反而多花钱**
   测 `TWR (Flash + Flash + Sol)` 时我原本指望能再省一笔，结果总均分掉到 **97.2 分**（超难层 93.3 全场垫底，跨层事件穿透题只认出 1/3 的隐式契约拿 88 分，嵌套投影卡在 84 分），**总账单反而涨到了 $14.12，比标准组的 $10.97 贵出 28.7%**。原因很简单：弱审查员漏掉了隐蔽漏洞，团队不得不在错的方向上多跑几轮返工，把预算全耗在了无效拉锯里。
3. **保持“写手与审查员模型异构”，往往比一味堆同款高价模型更有收益**
   把写手从 `Flash` 升到与审查员同款的 `GLM-5.3` 后，`TWR (GLM-5.3 + GLM-5.3 + Sol)` 费用翻倍到 $20.39，均分反而降到了 97.7（Jinja2 模板扩展题只拿 88 分）。单靠一道题的波动还不足以做绝对定论，但这个对照释放了一个很值得留意的信号：**写手与审查员保持模型异构，不同模型家族的推理习惯互补，或许能避开同模型互审时的思路盲区，从而在更低成本下换来更稳的质量收益。**
4. **专家视角不只是“抓漏”，更重要的是“挡住误报”**
   在那道“完全无缺陷的 [Astropy 干净 PR](https://github.com/astropy/astropy/pull/3824)”审查题上，没有专家把关的队伍统统只拿到 **40 分**——它们把“补丁上下文没把文件头完整导入语句展示出来”这种非阻塞细节硬当成严重缺陷打回。其实 `TWR 标准组` 的审查员首轮同样报了这个假警（初审 70 分），但**门前的 `Sol` 专家终裁一眼看出这是过度挑刺，直接驳回误报放行通过，把这题拉回 100 分**。
5. **同池自由组队的“物理覆写”与“自由选模漂移”：既不稳定，也不省钱**
   对比拥有**一模一样模型池**的 `Free-Team` 与 `TWR 标准组`，结果尤其耐人寻味：`Free-Team` 均分低了 **4.2 分**（95.1 vs 99.3），总成本反而高出 **32.5%**（$14.53 vs $10.97）！拆开轨迹看，病根出在两点：
   - **并发写冲突导致内容撕裂**：在 React Hook Form 双特性协同题上，两个子代理因为没有可写边界隔离同时修改同一个源文件，发生物理覆写损坏，得分跌到 **60 分**（同一道题上，单跑 `Flash` 自省也把首轮写对的代码改崩至 **30 分**）；
   - **严重的“自由选模漂移（Model Selection Drift）”**：即便主控 `GLM-5.3` 手里挂着便宜的 `Flash`、均衡的 `GLM-5.3` 和高阶的 `Sol` 三档工具，它在有调用明细的 9 道高难/超难题里，**仅 3 题调用了廉价的 `Flash`**；有 4 题直接跳过 `Flash` 硬上 `GLM-5.3 + Sol`（单题最高烧掉 $1.91），另有 2 题干脆只靠 `GLM-5.3` 硬撑（导致离线乐观回滚题停在 88 分）。**靠主控临场发挥既省不了钱、也保不住质量；只有靠 TWR 的固定拓扑契约，把廉价模型锁死在主实现链路、把专家模型锁死在终审门禁，才能同时兑现确定性与性价比。**

### 4.4 延伸到 11 月新模型：打破“能力-沟通-价格”不可能三角

跑完上述全矩阵后，11 月以来各家又陆续更新了 **Gemini 4**、**GPT-6.2**、**Claude Fable 5.2** 等新一代模型。把 **[Artificial Analysis 综合智能评测](https://artificialanalysis.ai/leaderboards/models)**（覆盖 Terminal-Bench 4.1、FrontierCode-AA 2.0 等工程推理基准）与 **[Arena 众测榜单（2026 年 11 月数据）](https://arena.ai/leaderboard/chat/text/chinese)** 对照着看，会发现单模型选择其实卡在了一个“**能力—沟通—价格**”的三角困境里：

- **旗舰全能型（`Claude Fable 5.2`、`Claude Opus 5.5`）**：**强项**是编码与沟通双优，在 **[Arena Agent Coding](https://arena.ai/leaderboard/agent/code)** 与 **[Agent Chat 交互榜](https://arena.ai/leaderboard/agent/chat)** 稳居前二；**短板**是太贵，Agent Coding 单任务中位成本高达 **$16.22–$32.65**（Artificial Analysis 评测也要 $10.04–$26.54），日常全流程用它根本扛不住。
- **工程性价比干将（GPT-6 系列及轻量编码模型）**：**强项**是写代码与守边界性价比极高——**[Arena Agent Coding 帕累托前沿](https://arena.ai/leaderboard/agent/code)** 上 `MiMo-V2.6-Flash`、`DeepSeek-V4.1-Flash`、`GPT-6.1 Terra` 单任务仅 $0.11–$0.29；`GPT-6.2 Sol`（及 `Astra`）在 **[Artificial Analysis](https://artificialanalysis.ai/leaderboards/models)** 拿到 57 分（$1.01/次），并在 **[Arena Alignment](https://arena.ai/leaderboard/agent/alignment)** 守界诚实度排第 1。**短板**是沟通生硬——**[Arena 中文文本榜](https://arena.ai/leaderboard/chat/text/chinese)** 上整个 GPT 系列与多数性价比编码模型全掉出前 15，**[Agent Chat](https://arena.ai/leaderboard/agent/chat)** 里 `GPT-6.2 Astra / Sol` 也退居第 11–12 位，直接对话常是满屏技术“黑话”。
- **人机沟通王者（`Gemini 4 Hydrogen`）**：**强项**是理解与表达——以 **1,601 分** 稳居 **[Arena 中文文本榜](https://arena.ai/leaderboard/chat/text/chinese) 第一名**，在 **[Agent Chat 交互榜](https://arena.ai/leaderboard/agent/chat)** 性价比前沿也高居前三（$1.05/次），极擅长把模糊需求翻译成清晰人话。**短板**是写重度代码吃亏——在 **[Arena Agent Coding](https://arena.ai/leaderboard/agent/code)** 排第 15、**[Alignment](https://arena.ai/leaderboard/agent/alignment)** 排第 13；在 **[Artificial Analysis](https://artificialanalysis.ai/models/gemini-4-hydrogen)** 综合分仅 54 分，且因输出“话痨”（304M token）导致重度任务均耗飙升到 **$3.16**，性价比远逊专攻编码的模型。

换句话说，单用任何一个模型都要妥协：要么烧天价用顶配旗舰，要么忍受工程模型晦涩难懂的“黑话”，要么拿擅长沟通的模型去高价硬啃重代码。而在 **TWR 不绑定任何一家厂商的工位分工下，这个三角困境直接迎刃而解**：

- **把最懂人话的模型放在 Lead（主控）位（如 `Gemini 4 Hydrogen`）**：主控不写业务代码，专门负责吃透你的真实需求、精确拆包定界，并在过门节点把底层成员吐出的晦涩“黑话”与评审细节，精准翻译成人类一眼看懂的自然中文——因为主控的交互汇总量远小于一线改代码，既把沟通体验拉满，又不会触发它写长代码烧钱的弱项；
- **把繁重的开发、审查与关键终裁自由配给各家最适配的工程模型**：高频写码试错交给 `DeepSeek-V4.1-Flash`、`MiMo-V2.6-Flash`、`Claude Haiku 5.5` 或 `GPT-6.1 Terra` 等极致轻量快手；主力审查与重度实现（**Owner / Challenger**）按预算选用 `GPT-6.2 Sol`、`Claude Sonnet 5.5` 等真正在 11 月编码前沿榜单上高性价比领先的主力；到了关键门前的单波终裁，再按需请出 `Claude Fable 5.2 / Opus 5.5` 或 `GPT-6.2 Astra` 把一次关——既吃到了顶级工程模型的技术上限与极低均价，又彻底不用忍受“黑话”拉扯的内耗。

![图 5：TWR 跨模型工位互补：让「会说话的」当管家，让「能苦干的」写代码](assets/article/03b-model-complementarity.png)

*图 5：TWR 跨模型工位互补——把高沟通模型放在 Lead 翻译意图，把高性价比工程模型锁在后台执行与审查*

**让擅长沟通的对齐需求，让性价比高的工程模型扛下开发与初审，让最贵的模型只在门前把一次关——让偏科的强模型互相兜底，比单押任何一家全能旗舰都更划算。**
---

## 五、刮骨疗毒：从 v1、v2 到 v3，我为什么删掉 1.28 万行旧架构？

前面 135 次基准实测与多模型分工的好成绩，其实是 TWR **演化到第三代（v3）后交出的毕业答卷**。在此之前，这套系统走过了一条“**v1 长 Skill 版 → v2 重型状态机与复杂门禁版 → v3 工具中心与轻硬阶段门禁重写**”的弯路（完整复盘见 [《Runtime v3 验收规约》](runtime-v3-charter.md)）。

如果说 v1 是靠写长篇 Skill 提示词赌模型自觉，那么到了 **v2 版本**，我又踩进了另一个极端——犯了一个很典型的“传统后端架构师”毛病：总想用一套精密无比的内存状态机和复杂门禁协议，把 AI 管得死死的。

在 v2 的旧架构里，我写了整整 **1.28 万行实现代码**，外加 **1.24 万行测试代码**（近乎 1:1 的测试实现比，前七大测试文件里有六个在测状态机内部形状）。我在内存里维护了一套复杂的实时状态机、单独落盘了一本急切同步的“权威状态总账（`state.json`）”、要求模型交卷时严格对齐复杂的报告契约与内部引用格式，还在底层套了三层对模型完全不透明的严格校验器。

结果刚投入真实端到端测试，问题就集中爆发了：**在记录在案的 20 起真实全链路故障里，有足足 11 起不是模型不会写代码，而是模型在干完活之后，在“门内”被我自己设计的复杂报告契约硬生生拒签卡死了。**

- **把大模型逼成“协议会计”**：明明代码已经改对、单测全绿，只因为模型交卷时漏填了顶层证据引用、误填了裸报告 ID、或只读角色顺手带上了制品参数，工具当场拒签；模型为了试错发出的探针请求又占用了防重幂等键，直接把当前轮次锁死；
- **平行状态宇宙与无解死门**：偶尔进程断在“写完总账但文件快照还没落稳”的半途，重启后“独立状态文件”和“磁盘上的真实文件”直接失步分裂，前置检查把所有入口堵死，既不让前进也不给回退路径；
- **对模型不可见的事后黑盒校验**：写手调用交卷时看到“已接收”便安心下线了，等主控推进下一阶段时，底层的第三层校验才异步报错说某项引用不合规——此时写手早已下线，面对冰冷的错误码完全丧失了当场自愈的能力。

陷入窘境的那几天，我停下来审视系统里接入的开源 Spec 契约实现——**[OpenSpec](https://github.com/Fission-AI/OpenSpec)**，思考了一个问题：**为什么同在一个工程里，OpenSpec 始终能稳定运行、从不出偏差？**

答案其实简单到让人意外：**OpenSpec 压根没有复杂的内存状态机或平行状态快照，它只靠“一次同步命令行调用，直接对磁盘上的目录做一次总检查”。**

我顺着这个思路回头翻看那 11 起门内拒签的修复记录，才发现自己一直都在外围适配层“打补丁擦屁股”——帮模型规范化裸报告 ID、替只读角色静默剥离误交的制品字段、在派单时把上一轮报告 ID 塞进文本、把底层发现提升到顶层字段……外围补丁越打越厚，治标却不治本。那一刻我一下子想通了：**在大模型协作系统里，工具接口的形状与阶段门禁的轻重，往往比模型的智商更能决定系统的稳定性与维护成本。**

于是我没再打补丁，直接把那一万多行旧状态机与状态形状测试全部砍掉，彻底转向**工具接口重设计与阶段硬门禁**，写出了极简、核心引擎不依赖任何第三方运行库的 **[TWR v3 工具中心内核](runtime-v3-charter.md)**——也正是在这套内核稳定之后，我才拉起了前文那场 15 题 × 9 组的基准测试。

![图 6：从 v2 胶水灾难到 v3「工具中心」内核架构](assets/article/04-tool-centric-kernel.png)

*图 6：向 OpenSpec 取经后的架构重生——从 v2 胶水灾难到 v3「工具中心」内核*

### 支撑新内核的四条“工具中心”原则

1. **任务目录即状态，消灭一切平行总账**
   我彻底废除了独立的全局状态文件。用 `tw open --name <任务名>` 立项后，项目下的 `.team-work/tasks/<任务名>/` 文件夹就是**唯一事实源**（名字即地址，目录在状态就在）。当前处于哪个阶段、哪一波成员在途、能不能过门禁，全部由纯函数从目录文件现场重算得出；随时敲一行 `tw run` 或 `tw gate` 都是零副作用的只读体检，断电重启或换个新窗口接手，状态分毫不差。

2. **模型只供语义，用“参数表物理隔离”断绝自审与越权**
   凡是系统能从目录和事件流里自己推算出来的簿记（报告 ID、轮次号、被回应的评审关联），一律由内核在底层自动挂接，绝不让模型手填。更关键的是，所有成员统一通过最稳健的命令行交卷，并在**工具参数表上做了物理隔离**：

   ```bash
   # 1. 写手交卷 (tw deliver)：参数表物理删掉了 recommendation（自评结论）字段！
   #    作者想自我表扬都没输入框；只需提交做了什么 + 完整交付路径清单：
   tw deliver --task auth-refactor --key d1-8f2a --outcome delivered --summary "完成令牌并发刷新逻辑并通过单测" --paths src/auth/refresh.ts

   # 2. 审查/专家交卷 (tw review)：参数表物理删掉了 --paths（交付物路径）字段！
   #    只读评审者哪怕想改代码也无处提交路径，只能对这版快照出具评审结论：
   tw review --task auth-refactor --key d2-c91e --recommendation accept --summary "并发退避锁与异常边界覆盖完整"
   ```

   这一刀下去，不仅早期九成以上的格式拒签故障直接消失，“作者自审”和“裁判下场改卷子”也在物理接口层被彻底堵死。

3. **工具调用是唯一检查点，越界当场同步拒签并给修复出路**
   成员敲下回车的那一刻，`tw deliver` 在同一次同步调用内部一次性完成**可写白名单校验、文件存在性验证与原始字节 SHA-256 快照落盘**（`snapshots/<digest>.json`）。如果写手顺手越界改了未授权的公共文件，系统绝不等到事后异步算账，而是当场在终端拦死并把合法出路直接贴给它（如下为拦截回执的精简示意）：

   ```text
   ❌ 拒绝交付：路径 src/config/global.ts 不在本派单可写范围 [src/auth/:source]。
   💡 修复指引：不要修改派单外文件；请撤销范围外改动后仅交付授权路径，
      若完成目标确需跨范围修改，请以 --outcome blocked 交付（--paths 留空）并说明原因，
      保留原有效制品，由 Lead 请用户确认后再扩权重派。
   ```

   如果某个**已登记过快照的制品**后来在磁盘上被意外改乱，内核也能在评审或过门检查时立即抓出摘要不一致，引导成员用 `tw restore --task <任务名> --path <路径>` 从不可变快照还原原始字节。模型当场就能看懂错在哪、照着回执自愈，告别无头苍蝇式的盲目重试。

4. **门只在阶段流转，双指纹锁死且绝无“死门”**
   在阶段内部，引擎只负责派发与收卷；只有跨阶段过门时，才集中核验磁盘当前字节与快照一致、测试证据齐全、以及非作者审查与专家终裁新鲜有效。到了方案批准和最终验收两道人工门，`tw decide` 生成的批准凭证会同时绑定**制品内容指纹与评审链指纹**——事后哪怕代码或评审报告被改了一个字节，旧批准瞬间失效重签；同时每次门禁拦截都强制附带至少一条合法恢复边，从设计上杜绝“死门”。

---

## 六、实战打磨的四道硬骨头：并发、崩溃、人话汇报与定制规则

跑通基准测试之后，在日常真实需求里反复打磨 TWR 的过程中，真正决定它顺手与否的，是解决下面这四个工程问题：

### 6.1 多包 DAG 物理写互斥，与“只点杀出错包”的定点返工

面对大型需求时，单写手串行太慢，而自由并行又会重演前文“React Hook Form 题目里两个子代理互写覆写、得分暴跌至 60 分”的惨剧。在 TWR 中，主控通过 `tw plan` 把任务拆成带依赖拓扑的多工作包有向无环图（DAG）：

![图 7：多工作包 DAG 物理写互斥与「不连坐」定点返工机制](assets/article/05-dag-selective-rework.png)

*图 7：多工作包 DAG 物理写互斥与「不连坐」定点返工机制*

- **开干前的目录祖先互斥校验**：`tw plan` 按文件系统路径的祖先层级严查同波并行包。只要包 A 申请写 `docs/`、包 B 申请写 `docs/guide.md`，系统立刻识别出它们共享同一棵物理目录树并当场拒绝，从源头杜绝并发踩踏。
- **组合接缝审查与按包定点返工（绝不连坐）**：同波各包交齐后，非作者审查员统一审视各包质量与包间接口接缝。一旦发现某包有必改漏洞，审查员在 `tw review` 的 `findings` 中通过显式 `scope`（例如 `{"kind":"packages","ids":["billing"]}`）精准点名；下一波推进时，系统**只唤醒出错的 `billing` 包写手返工，而已通过的 `auth` 包保持锁定免跑，不陪跑浪费一分钱 Token。**

### 6.2 消灭“幽灵波次”与防止崩溃双发的确定性收单对账

在异步多代理环境里，进程随时可能中断。最危险的窗口期出现在“主控刚在日志里记下已派发，紧接着调宿主创建子会话的那一秒”——如果此时进程崩溃，重启后只信日志，系统就会永远傻等一个根本没醒过来的**幽灵波次**；如果不加核验直接重派，万一刚才那个写手其实已经在后台跑起来了，又会生出**两个影子写手同时改同一份代码**。

为了拔掉这颗雷，我设计了**两阶段锁 + 确定性会话 ID + 冻结正文 SHA-256 收单对账**：

1. **两阶段锁（绝不持任务锁干等大模型）**：推进波次时，先按派单唯一 key 获取轻量投递锁，再短持任务锁重验波状态，把**原字节冻结的派单正文连同 SHA-256 摘要**写进 `journal.jsonl`，随后立刻释放任务锁去调宿主，绝不阻塞其他操作；
2. **确定性子会话 ID（先登记、后创建）**：每个派单的子会话 ID 由 `任务名 + 派单键` 的 SHA-256 哈希确定性生成，先落盘映射表，再调起宿主创建会话；
3. **深入宿主事件流核对 SHA-256 收单证据**：重启恢复或核查在途任务时，派发器拿着冻结正文的 SHA-256 直接核对宿主的真实事件流与持久化快照——确认本轮正文已被宿主收妥才踏实等待；若确认旧轮还在跑则诚实等待旧轮结束；遇到任何无法证明边界的模糊状态，宁可保留现场并出卡请人确认，也绝不盲目双发。

### 6.3 让协作“说人话”且不刷屏：清晰汇报、降低认知成本与途中降噪

多 Agent 系统用得烦，往往不是代码没写对，而是**人一直在被系统的噪音和黑话消耗精力**——开局一连串冗余确认弹窗、半路成员不停发“我开始看了”、到了门前又甩给你满屏内部编号和原始 JSON，让人看半天都不知道到底改了什么、该选哪一项。围绕“让人类只花最小认知成本拍板”，我做了三层改造（详见 [《基于认知信息差的派发意图优化》](dispatch-intent-optimization-plan.md) 与 [《成员汇报与卡片交互设计》](member-reporting-and-card-ux-design.md)）：

- **只对齐真正的“认知信息差”，无歧义直接零弹窗开干**：只要你在提需求时把目标、范围和分工交代清楚、且与仓库现状不冲突，系统直接登记开干，不再弹多余的确认卡打断心流；只有当 AI 自己做了推断补全、发现指令与代码库现状有冲突，或存在影响走向的未决分歧时，才精准弹出一张卡请示。
- **底层只交纯事实、主控负责“说人话”排版**：运行时不再在底层死板拼接卡面模板，而是只输出结构化中文纯事实（例如合同条款、变更前后对比、各包交付与评审进度摘要）和绑定指纹的选项；主控拿到后按人类阅读习惯重新组织呈现——**核心结论、实际影响、待定风险和需要你拍板的选项全部摆在最前面，冗长的原始需求与备查细节统一后置**，一眼就能看清该怎么选。
- **挡掉 78% 的途中废话噪音 + 范围争议早停**：复盘 103 个真实成员会话的 581 次主动发消息记录时，我发现**其中 452 次（约 78%）都是交卷前“我开始看代码了”“我快写完了”之类的无效播报**，不断把主控唤醒又推进不了任何实质状态。于是我在消息发送前挂了一道软拦截钩子：成员没通过 `deliver` / `review` 正式交卷却想半路发消息时，先温和提示它把进度收进正式报告；只有回复主控追问或遇阻塞紧急求助时，下一步立刻放行。同时配合**范围争议早停纪律**——一旦发现需求含糊或必须跨界改代码，成员立刻以 `blocked` / `escalate` 叫停并请示人类，不耗尽 3 轮额度在越权问题上空转。

### 6.4 灵活而不失控：按角色、场景与目录层层覆盖的自定义规则模块

拿掉长篇 Skill 之后，另一个紧迫的工程需求是：**如何在锁死工作流安全底线的同时，让不同团队、甚至同一位开发者在不同项目里都能自由定制规范？** 我把规则拆成了一套模块化体系（详见 [《提示词注入优化方案》](prompt-injection-optimization-plan.md)）：

- **顶部“TWR 固定契约”不可覆盖，兜住交付底线**：每张成员派单最顶部都有一段由内核锁死的固定职责声明（怎么用命令行交卷、禁止作者自审等），任何外部配置文件都无法改写或覆盖，确保流程纪律永远不会因为自定义改坏。
- **按“角色 + 场景”按需检索，不往上下文硬塞废话**：规则库按通用规则、各岗位角色（`owner` / `challenger` / `expert` / `lead`）与具体工程场景（如 `design` / `implementation` / `test` / `code-review`）分目录存放。派发某一波任务时，引擎只读取当前角色在当前阶段用得上的那几份规则，按需注入，避免无关规范稀释注意力。
- **三层目录优先与追加合并（个人全局 → 出厂默认 → 当前项目）**：针对同一相对路径下的规则文件，运行时按三层自动合并：**优先读取个人全局目录（`~/.team-work/rules/`）覆盖出厂默认（缺失则回退包内出厂默认），再与当前项目根目录的 `team-work/rules/` 按“规范 / 红线 / 建议”三标题追加合并**。这样既能让你个人的编码偏好跨所有项目自动生效，又能让团队按当前项目的特殊习惯随时修改一份 Markdown，下一波派单即刻生效。

---

## 七、整体架构、宿主落地与跨平台移植

聊完内核设计与实战打磨机制，一个很自然的问题是：整套系统内部是如何分层的？它在真实宿主里怎么跑起来？如果想迁移到其他 Agent 平台，改造成本高不高？

先直接看 TWR 的四层解耦架构（完整边界规约可参考仓库的 [《TWR 框架架构设计》](twr-framework-architecture-design.md)）：

![图 8：TWR 四层解耦架构总览](assets/article/05b-architecture-overview.png)

*图 8：TWR 四层解耦架构总览——Workflow、策略规则库与 CoreRuntime 核心引擎完全平台无关，仅最外层对接宿主*

1. **Workflow 工作流定义**：纯 JSON 配置，负责定义工程阶段、合法流转边、阶段门禁与路由策略，改流程不用改内核代码；
2. **Team-work 策略与规则库**：纯数据与 Markdown 资产，负责声明角色档位、收敛轮次以及个人/项目可 DIY 的三层执行纪律；
3. **CoreRuntime 确定性核心引擎**：包括波次与分包机（`waves`）、同步总检查（`intake`）、纯函数门禁（`gate`）和事务存储层（`store`），基于原生 Node.js 运行，**核心引擎不依赖任何第三方运行库**，100% 读写项目本地的 `.team-work/tasks/<任务名>/` 目录；
4. **DSH 平台绑定层（PlatformBinding）**：整套框架唯一与具体编码宿主耦合的薄适配层，负责把底层波次与门禁对接到 **DSH（DeepSeek Harness）** 的子会话与插件界面。

### 7.1 为什么首选 DSH 平台？

DSH 原生提供了四个对多智能体运行时非常契合的基础设施：

1. **原生可续聊的子会话生命周期**：支持创建持久化子会话、按身份发消息唤醒已有会话继续多轮增量返工，以及精确指定每个子会话的模型与推理强度；
2. **开放的执行与会话拦截钩子（Hook）**：让我能以零侵入的方式挂载两道防呆保护——主控轮询等待 `sleep` 时的防呆确认，以及第 6.3 节介绍的“途中消息软引导”（在成员交卷前拦截冗余播报，引导它把阶段进度收进正式报告，避免频繁无效唤醒主控）；
3. **原生插件配置页与三档候选池热更新**：支持在可视化界面按当前配置档（Profile）管理轻量、主力、专家三档候选池，并在同波派发时优先避开同家族模型碰撞，实现更稳健的异构对抗；
4. **透明可查的底层持久化事件流**：直接支撑了第 6.2 节“防幽灵波次与防双发”的 SHA-256 收单证据对账。

### 7.2 移植到其他宿主平台需要对接什么？

由于 TWR 的核心状态推导、门禁校验和命令行工具（`tw dispatch-plan` / `tw deliver` / `tw review`）完全平台无关，脱离任何插件也能直接在纯终端跑通完整工作流；如果要将 TWR 的自动化体验移植到其他宿主平台（如 Claude Code、OpenCode 等），**完全不需要改动内核代码，只需在最外层编写一层薄薄的宿主绑定（PlatformBinding）**，主要对接两个常规环节：

1. **子代理派发与续聊对接**：读取 `tw dispatch-plan` 导出的波次清单，对接目标宿主的原生接口——首轮派发时拉起对应模型档位的子会话，打回返工时则唤醒原有子会话继续修订；
2. **可选的执行期 Hook 对接**：如果目标宿主支持工具调用前后的 Hook 拦截点，即可顺手挂接轮询防呆与途中消息防噪提示；即便宿主暂未开放 Hook，TWR 依然能依靠命令行交卷时的可写范围同步校验与 `tw restore` 快照还原兜住安全底线。

---

## 八、下一站：灵活多阶段流转，以及“三层分治”协作蓝图

把单阶段、单任务这条线打磨扎实之后，**下一步我计划重点突破工作流编排灵活性与跨工作区并行规模这两大方向**（详见 [《Runtime 演进路线图》](runtime-roadmap.md)，注：以下方向均处于规划演进中，尚未实装上线）：

1. **方向一：支持多阶段灵活编排、丝滑流转与回退，补齐轻便多阶段工作流**
   当前版本在**单阶段、单任务**上的表现已经比较稳定，但面对跨多个阶段的复杂需求时，**多阶段灵活编排、阶段间丝滑流转以及异常回退**还缺乏足够的底层支持，往往需要人工介入衔接；同时也缺少一些开箱即用的**轻便多阶段工作流**——比如日常高频用到的“**问题定位 → 修复 → 审查 → 测试验收**”这类精简闭环。下一步，我计划重点补齐多阶段编排、顺畅流转与回退的基础支持，并沉淀出轻便好用的日常多阶段工作流。
2. **方向二：引入多会话管理框架，打造“主 Lead 派发多 Lead”的三层分治研发体系**
   单个 TWR 任务虽然能通过可写路径互斥做好同一工作区内的分包协同，但仅靠单实例 TWR，**无法完成独立项目在多分支（Multi-Branch）、多仓库（Multi-Repo）、不同 Git Worktree、不同运行环境或重叠修改路径下的大规模并行开发**。

   要解决这个问题，必须向上接入一层专门的多 Agent 会话编排与管理框架（目前主要考察和考虑引入的是开源多智能体管理平台 **[Multica](https://github.com/multica-ai/multica)**，但底层并不会与单一框架写死绑定），演化出清晰的**三层分治协作架构**：
   - **第一层（顶层管理层 · 主 Lead + 多会话编排框架）**：面对跨模块或跨仓库的复杂大任务，由顶层 **主 Lead（Manager）** 完成全局拆解后，借助多会话编排层（如考虑中的 Multica）将子任务并行派发给**多个独立的子会话 Lead**；
   - **第二层（多会话物理隔离层 · 跨仓库 / 跨分支 / 跨 Worktree 并行）**：每个获派的子 Lead 各自驱动一个**完整的 TWR 任务闭环**，分别在**不同会话、不同仓库、不同环境、不同分支或不同 Git Worktree** 上独立工作，从而彻底补足单实例 TWR 无法跨工作区与重叠路径并行开发的短板；
   - **第三层（单任务内 · 多阶段流转与多包 DAG 闭环）**：在每个独立的 TWR 任务内部，继续通过“房间与门”的阶段门禁、多工作包 DAG 互斥并行、非作者审查与专家单波终裁，守住每个子任务的交付质量。

![图 9：基于多会话编排框架的「主 Lead 派发多 Lead」三层分治协作蓝图](assets/article/06-three-tier-blueprint.png)

*图 9：基于多会话编排框架（如重点考虑中的 Multica）的「主 Lead 派发多 Lead」三层分治协作蓝图*

在这套三层分治的架构里：**宏观上靠多会话管理框架撑起跨工作区的并行广度，微观上靠每个子会话内部的 TWR 守住代码与架构的确定性深度。**

---

## 结语

回看这一路——从在多 Agent 群聊里天天当“救火队员”，到经历 v1 长 Skill 换模型失灵、v2 复杂状态机反噬后挥刀砍掉 1.28 万行旧代码重写出 v3 工具中心内核，再通过 135 次对照评测验证了“1/6 成本、99.3 分”的实战上限，我最大的感悟其实很朴素：

> **单模型的上限决定了单兵能触及的高度，但真正能打破“能力—沟通—价格”不可能三角、把 AI 协作稳稳放进日常生产仓库的，从来不是再多写两千字提示词，而是那一套“让高沟通模型负责对齐、让高性价比工程模型专心干活、让强模型只在门前把一次关、让人永远握着方向盘”的确定性 Harness。**

如果你也在为大模型落地时的“顶配烧钱、工程模型满屏黑话、多机群聊越改越乱”而头疼，希望 TWR 走过的这些弯路、工具中心设计哲学与三层演进蓝图，能为你省下几个月试错的时间。欢迎访问 **[team-work-runtime GitHub 仓库](https://github.com/liyangink/team-work-runtime)** 一起交流探讨！

---
## 参考资料与引用文献

### 一、TWR 开源仓库与核心设计文档

1. **team-work-runtime (TWR) 开源主仓库**：[https://github.com/liyangink/team-work-runtime](https://github.com/liyangink/team-work-runtime)
2. **TWR 多智能体协作范式与单模型工程能力基准评测报告（15 题 × 9 组全矩阵）**：[docs/workflow-evaluation-report.md](workflow-evaluation-report.md)
3. **多智能体研发工作流评估：业界案例与核心判断**：[docs/workflow-evaluation-research.md](workflow-evaluation-research.md)
4. **Runtime v3 验收规约（工具中心重写）**：[docs/runtime-v3-charter.md](runtime-v3-charter.md)
5. **TWR 框架架构设计文档**：[docs/twr-framework-architecture-design.md](twr-framework-architecture-design.md)
6. **TWR 运行模型与阶段门禁说明**：[docs/team-work-runtime-model.md](team-work-runtime-model.md)
7. **TWR 高阶机制设计方案**：[基于认知信息差的派发意图优化](dispatch-intent-optimization-plan.md) · [提示词注入优化方案](prompt-injection-optimization-plan.md) · [成员汇报与卡片交互设计](member-reporting-and-card-ux-design.md)
8. **Runtime 演进路线图**：[docs/runtime-roadmap.md](runtime-roadmap.md)

### 二、前沿工业界实践与开源协作生态

9. **Google Research（2026.11）**：*Advancing science & engineering with Antigravity's /teamwork feature* — [https://research.google/blog/advancing-science-engineering-with-antigravitys-teamwork-feature/](https://research.google/blog/advancing-science-engineering-with-antigravitys-teamwork-feature/)
10. **Google Antigravity `/boost` 官方文档**：[https://antigravity.google/docs/boost](https://antigravity.google/docs/boost)
11. **OpenAI**：*Harness Engineering* — [https://openai.com/index/harness-engineering/](https://openai.com/index/harness-engineering/) · *OpenAI Agents SDK* — [https://github.com/openai/openai-agents-python](https://github.com/openai/openai-agents-python)
12. **Anthropic**：*Building Effective Agents* — [https://www.anthropic.com/research/building-effective-agents](https://www.anthropic.com/research/building-effective-agents) · *Effective Context Engineering for AI Agents* — [https://www.anthropic.com/research/effective-context-engineering-for-ai-agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) · *Effective Harnesses for Long-Running Agents* — [https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
13. **Chroma Research**：*Context Rot: How Increasing Input Tokens Impacts LLM Performance* — [https://research.trychroma.com/context-rot](https://research.trychroma.com/context-rot)
14. **Cognition AI**：*Don't Build Multi-Agents* — [https://cognition.ai/blog/dont-build-multi-agents](https://cognition.ai/blog/dont-build-multi-agents)
15. **OpenSpec（开源 Spec 契约实现）**：[https://github.com/Fission-AI/OpenSpec](https://github.com/Fission-AI/OpenSpec)
16. **OMO（oh-my-openagent）**：[https://github.com/code-yeongyu/oh-my-openagent](https://github.com/code-yeongyu/oh-my-openagent)
17. **Multica（开源多智能体看板与多会话管理平台）**：[https://github.com/multica-ai/multica](https://github.com/multica-ai/multica)
18. **Artificial Analysis 模型综合评测与成本基准（2026.11）**：[模型综合排行榜](https://artificialanalysis.ai/leaderboards/models)
19. **Arena AI 众测排行榜（2026.11）**：[中文文本榜 Text Arena (Chinese)](https://arena.ai/leaderboard/chat/text/chinese) · [Agent Coding 编码榜](https://arena.ai/leaderboard/agent/code) · [Agent Alignment 对齐榜](https://arena.ai/leaderboard/agent/alignment) · [Agent Chat 交互榜](https://arena.ai/leaderboard/agent/chat)

### 三、多智能体失效、自我纠错与软件工程评测学术文献

20. **MAST（UC Berkeley, NeurIPS 2025）**：Cemri et al., *Why Do Multi-Agent LLM Systems Fail?* — [arXiv:2503.13657](https://arxiv.org/abs/2503.13657) · [GitHub 仓库](https://github.com/multi-agent-systems-failure-taxonomy/MAST)
21. **CooperBench（Stanford）**：*CooperBench: Why Coding Agents Cannot be Your Teammates Yet* — [arXiv:2601.13295](https://arxiv.org/abs/2601.13295) · [Stanford HAI 报道](https://hai.stanford.edu/news/ai-coding-agents-fail-at-teamwork)
22. **CriticGPT（OpenAI）**：McAleese et al., *LLM Critics Help Catch LLM Bugs* — [arXiv:2407.00215](https://arxiv.org/abs/2407.00215)
23. **大模型自我纠错能力边界**：Huang et al., *Large Language Models Cannot Self-Correct Reasoning Yet* — [arXiv:2310.01798](https://arxiv.org/abs/2310.01798) · Kamoi et al., *When Can LLMs Actually Correct Their Own Mistakes? A Critical Survey of Self-Correction of LLMs* — [arXiv:2406.01297](https://arxiv.org/abs/2406.01297) · Gou et al., *CRITIC: Large Language Models Can Self-Correct with Tool-Interactive Critiquing* — [arXiv:2305.11738](https://arxiv.org/abs/2305.11738) · Madaan et al., *Self-Refine: Iterative Refinement with Self-Feedback* — [arXiv:2303.17651](https://arxiv.org/abs/2303.17651)
24. **多智能体对抗辩论研究**：Khan et al., *Debating with More Persuasive LLMs Leads to More Truthful Answers* — [arXiv:2402.06782](https://arxiv.org/abs/2402.06782) · Smit et al., *Should We Be Going MAD? A Look at Multi-Agent Debate Strategies for LLMs* — [arXiv:2311.17371](https://arxiv.org/abs/2311.17371)
25. **评测基准文献与仓库**：[Multi-SWE-bench](https://github.com/multi-swe-bench/multi-swe-bench) · [SWE-Lancer: Can Frontier LLMs Earn $1 Million from Real-World Freelance Software Engineering? (arXiv:2502.12115)](https://arxiv.org/abs/2502.12115) · [DevBench / DevEval](https://github.com/open-compass/DevEval) · [SWR-Bench: A Benchmark for Evaluating Large Language Models on Software Code Review (arXiv:2509.01494)](https://arxiv.org/abs/2509.01494)
