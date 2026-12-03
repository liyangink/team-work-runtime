# Lead 提示词与按需帮助重构方案（1.1.6 基线复核版）

> 状态：方案设计。核查基线为 HEAD **81b8cba（根包 1.1.6）及本次读取时的未提交工作树**。本文是剩余优化的完整人工批准正文，不是实施记录。只修订本文；不改 Runtime、DSH、规则、Skill、测试、评测或历史任务，不联网、启动真实模型、打包安装或提交。以下明确标为「拟」的改动须获后续批准才实施。源码定位均指本次工作树，历史证据单独标明版本。

## 一、推荐方案与影响

**建议保留现已实现的成员降噪、按信息差确认、按卡种的呈现瘦身、结构化确认事实和现行意图合同；下一步主要减常驻重复、补全细分帮助、把变长的 Skill 分层，并用同基线对照验证效果。** 不重做已经通过相应机制实现的工作，不把确认卡事实、必要防呆、授权原话或恢复依据当冗余文本。尤其不恢复 Runtime 生成固定 Markdown 卡面的旧方向。

| 剩余工作（拟） | 改什么、有什么影响 | 不再做什么 |
| --- | --- | --- |
| 常驻提示与工具说明 | 系统分工表只留角色、授权/停手、普通委派和按需查询；不常驻实际三档首候选。两工具各有自足的短说明，`tw-dispatch` 不再拼入整张分工表；恢复详解迁细分帮助。 | 不改选模、会话、投递、登记、成员消息守卫或工具 schema。 |
| 帮助与规则寻址 | 保持 `tw help` 总览 19 命令及有效 Lead 通用规则，新增 `-h/--help`、命令和主题帮助；精确辨认帮助、零任务写入，必要的读取诊断进入 JSON。 | 通用规则已能经 help 读取，不再另造包内独占通道；不增加新的业务命令或校验/授权体系。 |
| 卡片内提示 | 保持 1.1.6 的分类、短审阅节选、同路径去重、人读索引，保留工作树的结构化确认卡专属段。仅清理包内默认确认段同固定底线的重复及普通派发同批重复等待文案；必要的专属细节仍随卡或完整契约可达；同步校准包内默认 Lead 总则的技术裁决指引，使已授权 skip 不再收到无条件要求 Expert 的提示。 | 不再取消所有决定卡规则，不在每次 `run`、机械卡或等待卡补通用长段，不缩减固定事实提示和结构化事实来凑预算，不改用户定制内容。 |
| Skill 与 references | 短入口聚焦何时操作与不得误操作，参数、分包完整形状、场景详解和恢复路径转到帮助或现有四篇 reference；修正实际资源基址和 clarity 接线说明。 | 保留已落实的 A1+B1+C1+D2+E1、裁决控制、scope、卡面完整性与授权纪律，不移除成员包内固定职责、不改历史冻结消息。 |
| 验证 | 重跑确定性回归，按 §九 单独评估字节/结构、真实宿主与模型行为；明确样本、缺项、请求分项的可观测条件及因果边界。 | 本轮只有设计核查与只读度量；历史模型轨迹不等于本方案效果，不为评估新建产品运行态治理。 |

**代价与判断：** 复杂操作可能多一次 help 或 reference 查询，缓存、长会话和用户定制规则使总体上下文成本不一定下降。当前 SKILL 已达 34,583 B，系统分工表仍在两个通道重复；但关键语义较旧版增加，不能追求回到旧 4–7 KB 的绝对目标而丢义务。确认卡专属规则的重复值得削减，真正审批、派发、进展的默认短规则已经很小，继续强压收益有限。建议先让细分资料可用，再精简常驻；验收以不漏事实、不弱化边界及可核对的结构节省为先。

本方案不另行修复历史写者停止证明、宿主通知可达性、跨崩溃恰好一次、语义自动授权或客户端渲染；不引入新门、角色、轮次、状态文件、已读缓存、LLM 压缩器或规则求解器。其他工程任务及已批准的方案原文不改。实际安装源码、当前 profile 和主线工作树并不自动相等。

## 二、已核验的基线与证据边界

### 2.1 提交与工作树分别认定

- 实查 `git rev-parse --short HEAD`、`git status --short`、`git diff 543be99..81b8cba` 及未提交差异；`package.json` 当前为 1.1.6。该区间为一条 81b8cba 提交，主要对应 [成员汇报、返工额度与意图确认卡设计](member-reporting-and-card-ux-design.md)。提交已包含 DSH 消息软引导、人工轮抵扣、按真实授权 gap 免卡、固定首/增量卡、短呈现与去重、UTF-8 跨块修复。不能把该设计的所有原拟项或当时 1.1.5 的实机测试一概当作新版本全量验收。
- 当前未提交改动包括 [路线 Y 确认卡与技术裁决设计](confirmation-card-layout-plan.md)和 [意图边界整合方案](intent-clarity-synthesis.md) 的实际接线：新式卡签事实非 Markdown，新语义整槽更新、按阶段执行合同复审、D2 原话投递、v1/v2 并存；以及 CLI、derive/gate/waves/store、domain/intent-contract、规则、两工具描述、Skill、references、测试及评测资料。下文以实际实现（非旧方案的“拟议”措辞）为准。综合方案正文的初荐 D1 不代表实际选择；[评测范围](../evals/intent-boundary-e2e/scope/README.md#L3-L12)和 [派单尾段](../runtime-v3/cli.mjs#L1927-L1941)明确当前为 A1+B1+C1+**D2**+E1。
- [仓库核心规则](../AGENTS.md#L30-L51)仍约束事实源、同步检查、合法恢复、人机分工及人工批准；[Roadmap](runtime-roadmap.md#L7-L9)已记录意图边界的试验和待复核状态。老条目（如历史每卡反吐公共必读段）保留作演进证据，不能当现行契约；后续实施只补准确进度，不修改已批准历史正文。

- 为标识本次实际源码，按 [package.json 的发布路径](../package.json#L43-L58)及 package.json 自身，在这些路径下以 `git ls-files --cached --others --exclude-standard -z -- <路径>` 取已跟踪与未忽略的未跟踪常规文件、去重按仓内相对路径排序；每文件原字节 SHA-256，以 `sha256 + 两个空格 + 相对路径 + LF` 拼接后再 SHA-256。本次该 **76 个源文件** 的聚合摘要为 `d3383750fae17306604ef3b4e24ec72b322beff0111c209dcf92687c9f1ba76a`（包括新 intent-contract；这是本轮只读源树标识，不是 npm 包清单/安装或先前 78 文件评测摘要）。评测前重新冻结实际候选全树/测试夹具与依赖，不把同 HEAD 当同字节。

### 2.2 历史与当前评测究竟证明什么

| 已有证据（本轮读取报告/源码，未重跑模型） | 可支持的结论与不可外推的部分 |
| --- | --- |
| [早期 GLM-5.3 受限观察](../evals/glm53-latest-eval/results/test-report.md#L5-L29)、[S1/S3](../evals/glm53-latest-eval/results/test-report.md#L71-L126) | DSH 0.2.2-rc.3、当时 1.1.5 未提交源码、单模型单次剧本；Skill 的 17,174 B/SHA 是**历史**被测数。确认前零派、增量呈现、正常收敛静止有轨迹；旧 ID 拒绝是确定性预检；S3 三轮 rework 未触发 Expert、汇总或门，S2/S8 未执行，S5/S7 部分观察。真实仓库可写，安全隔离前置未满足；旧执行入口已固定拒绝，绝不作为新试验启动器。 |
| 同一报告 [F-N1/F-N2](../evals/glm53-latest-eval/results/test-report.md#L158-L171) 和 [重复推进](../evals/glm53-latest-eval/results/test-report.md#L112-L120) | 当时 `findings[].packages` 被静默按未点名并扩大返工风险、Lead README 相对基址读取失败、在途重复调用被宿主兜底。当前已不是原输入合同：intake 拒绝旧 package/packages，help 已给通用 README（见 §三）；重复推进仍需行为验证。不能把旧故障复现当当前产品缺陷。 |
| [1.1.6 前的汇报设计样本](member-reporting-and-card-ux-design.md#L16-L35) | Lead 转交的脱敏使用统计：103 个分组会话、371 轮、581 次发送调用，其中 452 次在交卷前；另两个主会话的消息唤醒和正常结项唤醒不同。调用不是递达，途中不是一定冗余；本轮未读取真实会话或任务。旧的仓内两批样本发送次数均为 0，剧本差异明显，不是配对基线。 |
| [成员汇报/确认卡实机报告](member-reporting-and-card-ux-e2e-report.md#L3-L13)、[A–D](member-reporting-and-card-ux-e2e-report.md#L30-L60) | DSH 0.2.2-rc.5、543be99 + 当时未提交 77 文件、运行时 1.1.5；真实协调与原样重发两个样本各为尝试/软提示未发/接受/到达 = 2/1/1/1，按 gap 零意图卡/唯一固定首卡、人工轮抵扣一次追加、短提示与 stdout UTF-8 跨块有实证。宿主接缝实跑 7/9，2 个旧夹具起步失败，原 10/10 未达；固定首卡旧形 1,314 Unicode 字符、无 presentation 的观察不适用于现工作树新卡。非 GUI 验收，非新旧消息率对照。 |
| [意图边界隔离测试报告](../evals/intent-boundary-e2e/results/report.md#L3-L25)、[逐轮](../evals/intent-boundary-e2e/results/report.md#L29-L63) | DSH 0.2.2-rc.5、同一 GLM 5.3/high、各自独立物理格并做隔离探针，旧对照为 81b8cba，新为当时工作树 78 文件实际副本（不能凭相同 HEAD 宣称与今天所有字节相同）。7/17/96 修订六格机械通过；新版真实四角色有 D2、两次改标准同字节组合复审和定向返工。旧版同预算只到两 Owner 与 Challenger 后超时，已见角色两版均保留存量、处理最终要求；初始归槽由操作者固定，不证明自主归类。新版 Lead 首卡原话位置偏差、一次 severity 参数拒绝、对未执行的备选错误声称旧评审仍有效，均须保留为风险样本。 |
| [上项用量与回归](../evals/intent-boundary-e2e/results/report.md#L65-L124) | 业务段随覆盖更新稳定，完整派单不必等比例减少；两版可比的首两个 Owner + 首 Challenger 有实际 usage，旧版后链缺失。新版 90 条模型消息有 input/output usage；旧版 30 条中 29 条有 usage。最终历史隔离全量 640 项、632 通过、8 跳过、0 失败，仓库契约 16/16；仅为该报告的运行记录，不是本次重跑或未来候选的成绩。 |

### 2.3 当前装载及本轮实测字节

[插件装配](../dsh/index.js#L12-L58)注册系统提示、两个工具和三个嵌入 Skill，另外装配 sleep 与成员消息软引导（命中后才送回提示）；[技能注册器](../dsh/skill-embed.js#L25-L49)从磁盘读取三个入口并给资源基址。注册时读取不等于所有正文均随每次模型请求注入；reference 全文只有主动读取才进入该次工具上下文。实际宿主选源、缓存及请求装载另测。

本轮用本地 Node 24.15.0 执行**纯读取度量**：旧版本用 `git show <rev>:<file>`，当前用工作树字节；提取各版本源码中实际纯构造函数及常量（避开加载宿主 schema 依赖），直接调用 `decisionTableText/systemPromptSection/twDispatchToolDescription`，取 `twToolDefinition` 的 description 字面值并以当前函数核对。文件按 UTF-8 全文（含 frontmatter 和换行）；文本按 `Buffer.byteLength(text, "utf8")` 与 `[...text].length`，下表为**字节 B / Unicode 码点**，不计工具 schema、宿主消息外壳、其他系统提示、缓存或 token。档位空夹具 `{tiers:{}}`，无真实配置读取。

| 渠道或文件 | 543be99 | 81b8cba（纯提交） | 当前工作树 |
| --- | ---: | ---: | ---: |
| `decisionTableText()` | 1,569 / 709 | 1,342 / 586 | 1,743 / 757 |
| 系统段（空档位） | 1,956 / 876 | 1,729 / 753 | 2,130 / 924 |
| `tw` description | 318 / 180 | 291 / 137 | 932 / 424 |
| `tw-dispatch` description | 2,690 / 1,174 | 2,524 / 1,066 | 3,187 / 1,373 |
| [team-work SKILL.md](../skills/team-work-v3/SKILL.md) | 22,348 / 12,118 | 22,254 / 11,962 | **34,583 / 17,613** |
| [拓扑](../skills/team-work-v3/references/topology-and-cost.md) | 7,971 / 4,175 | 7,669 / 3,923 | 9,996 / 4,976 |
| [场景](../skills/team-work-v3/references/scenarios.md) | 15,977 / 6,747 | 15,977 / 6,747 | 22,464 / 9,414 |
| [DSH 编排](../skills/team-work-v3/references/dsh-orchestration.md) | 24,464 / 11,920 | 23,345 / 11,295 | 27,536 / 13,088 |
| [规则库](../skills/team-work-v3/references/rules.md) | 8,704 / 4,028 | 8,600 / 3,886 | 9,869 / 4,427 |

当前 SKILL SHA-256 为 `5f143e6293c68f679992a34eadcb45da4952b82d10b2428d4ada58d7a51b58d3`，不同于旧报告。三版本的派发 description 均包含一次完整的同版分工表（系统段另有一次）；空档位也有动态说明。如用合成对象三档各一个 `sample-provider`，模型 `sample-small/sample-medium/sample-large`，后两档 effort=high，当前系统段为 2,184 B/1,050 码点（仅此合成配置）；不能把真实 profile 候选或环境路径当文档默认值。四篇当前 reference 共 69,865 B，属于磁盘资源，非每次常驻。旧方案的 17,174 B Skill、3,236 B 派发说明、48,245 B references 等均不能继续作当前基线。

**默认呈现单份文本（不含卡事实、引号转义、兼容 JSON 别名或工具 envelope）：** 无用户规则、无项目追加，按 [rules 解析/分段/明晰读取器](../runtime-v3/rules.mjs#L293-L344) 与 [CLI 拼接](../runtime-v3/cli.mjs#L186-L196) 重算；旧两版按各自对应源码拼接。明晰资源路径统一替换为示意包根 `/FIXTURE-PACKAGE`，这样归一化尺寸与安装位置无关（旧方案含实际路径的 5,655/2,733/3,338 B 不是同一口径）。当前用真实 resolver（`userRulesRoot:null, projectRoot:null`）和 reader 输出再次复算一致。

| 卡片提示 | 543be99 | 81b8cba | 当前工作树 |
| --- | ---: | ---: | ---: |
| 新派发 | 2,698 / 980 | 230 / 78 | 230 / 78 |
| 实际进展/完成 | 3,303 / 1,173 | 344 / 116 | 344 / 116 |
| 真正人工审阅 | 5,585 / 2,061 | 835 / 333 | 835 / 333 |
| 意图确认 | 旧决定段同上（如命中决定点） | 固定正文、无 presentation | **6,764 / 2,628**（新式结构化卡）；历史卡另分流 |
| 确认与人工审阅混合 | 不以新式卡型区分 | 仅适用审阅短段，另有适用卡 ID 指路（长度随卡数） | 7,633 / 2,975 |
| 纯机械/普通查询/重复在途 | 旧分类可能附长段 | 无对应长提示 | 无（未合并实际待决确认/审阅的路径） |

当前 [固定确认底线](../runtime-v3/rules.mjs#L348-L348) 实测 **2,300 B / 910 码点**；包内 [决定文件](../team-work/rules/lead/decision/index.md#L1-L16) trim 后 4,830 B/1,884 码点，其中人工审阅正文 359 B/121 码点，独立确认段 4,403 B/1,695 码点，另有分段标记。共享 [审阅短节选](../skills/clarity-review/references/review-rules.md#L19-L21) 是 315 B/105 码点；带标题和归一化路径 474 B/210 码点。原公共必读与完整审阅仍可主动查阅，不再默认同卡反吐。确认数比 1.1.6 旧固定卡的提示多，是路线 Y 消费义务及新增语义的代价，有明显重复但不能扣除事实成本。

本轮另外用源码 `tw(["help"])` 及合成空 HOME（不存在的仓内夹具路径，不创建目录），项目根为本仓（同包根不作为项目追加），实测总览 JSON 字段 `ok/leadGeneralRules/leadGeneralRulesSources/commands/notes`，**19 项**（不含 help 本身），通用默认正文 3,315 B/1,275 码点，总 JSON 美化序列化 11,739 B/6,641 码点，紧凑 JSON 11,545 B/6,447；去掉两个 Lead 字段的美化 JSON 为 8,314 B/5,256（仅作分项统计，不拟删字段）。`tw -h`、`tw --help`、`tw review --help` 返回 `USAGE`；`tw help lead` 与未知主题仍返回同一总表（并非真细分帮助）。以注入的配置快照抛错调用原生 `tw` definition 的 help，返回 `TW_DSH_CONFIG_UNRESOLVED`、无 fix，子进程调用 0。无状态任务操作、无真实配置或宿主调用。

复算方法：现行可从 [settings](../dsh/settings.js#L53-L73)、[两工具](../dsh/tw-dispatch.js#L54-L60)、[tw description](../dsh/tw-tool.js#L52-L63) 取得上述文本；对三个时点分别调用 `resolveLeadRules({kind,userRulesRoot:null,projectRoot:null})`，将 `rules.map(r=>r.text.trim()).filter(Boolean).join("\n\n")` 按 `splitDecisionRules` 拆开。review 拼人工段与 `createClarityGuidanceReader()({shortReview:true})`（只规范包根路径），确认拼分类标签、`CONFIRMATION_FACTS_HINT`、确认段；混合再加一次标明适用人工审阅的标签，片段间两个换行。历史版取相应 Git 中的规则文本和同源 reader（543be99 公共或公共+审阅、81b8cba shortReview）；各文件按原字节统计。所有候选长度目标和模型评估方法另见 §九，不把这些静态尺寸当运行期 token。

## 三、逐项核查：已落地、过时与剩余项

以下是旧 §三 的逐项处置表，也覆盖旧 §一、二 的新基线；「已」指实际源码具备相应机制，不代表通过本次新测试。「工作树已」区别已提交版本。「待」是本方案若批准后的实施项。

| 当前来源（替换旧行号） | 核查结论 | 后续处理及冲突边界 |
| --- | --- | --- |
| [settings.js](../dsh/settings.js#L53-L73) 分工、选模与动态候选 | **部分已 / 待**：1.1.6 改为明确无 gap 可直接登记、成员不播报；工作树补事实 v1/v2 和裁决授权。仍长且输出三档第一候选。 | 保留新规则底线；四节精简、候选改按需 `tw models` 与原生精确查询。正式角色/包固定 ModelRef 不重选，缺档 unresolved。 |
| [tw-tool.js](../dsh/tw-tool.js#L19-L49)、[工具定义](../dsh/tw-tool.js#L52-L86) | **已 / 待**：1.1.6 合并 stdout/stderr 各字节块再解码、成功回执通知成员守卫，描述更新；当前描述又包含完整事实消费、豁免与裁决。细分帮助仍无，快照抛错在 help 之前。 | 缩短描述而不弱化 ID、字面数据、豁免和新旧分流；按需帮助及专用无快照分支见 §4.2。不改成功回执/错误解析及 memberGuard 接线，不声称全部错误有 fix。 |
| [tw-dispatch.js](../dsh/tw-dispatch.js#L54-L91) 同一分工表副本 | **待**：仍拼入整个表。既有 `nextAction` 说明含 wait-children、wait-prior-turn、recover 等，还新增事实/裁决/授权规则。 | 删除拼表并保留本工具独有防呆；会话、锁、冻结摘要、恢复边界迁 `tw help tw-dispatch` 和编排 reference，不能复用旧“已创建即成功”等措辞。保留参数和返回 schema（含 `userDirection`、尾斜杠及 kind 枚举指引）。 |
| [同文件对账/回执](../dsh/tw-dispatch.js#L355-L474) | **部分已 / 待**：健康批已无统一等待长 note 的旧重叠，失败或 recover 有独立 note；逐项 wait/created/followup 仍重复收单非完成、非通知承诺的长句。 | 只减同一健康批公共复述，兼顾无 presentation 的在途回执；逐项身份、回执、错误及恢复保留，§4.1。 |
| [sleep-confirm.js](../dsh/sleep-confirm.js#L274-L334)、[index](../dsh/index.js#L26-L54) | **保留已实现**：触发时才软引导；1.1.6 加入独立 memberGuard，send_message 走成员守卫、其余走 sleep，回合清理各有语义。 | 不改任何钩子、提示计步/派发世代、deferContext 或 fail-open，不合并两套守卫，不给模型额外长常驻说明。 |
| [member-message-guard.js](../dsh/member-message-guard.js#L26-L144)、[subagent-session.js](../dsh/subagent-session.js#L31-L102) | **1.1.6 已**：只对同父在册正式成员、当前已接纳冻结 key、确知未报告且实际发 Lead 的请求软引导；首发明确未送达，同 Step 不送，后一步重发一次放行，新的发送不享整轮白名单。有效报告（含 blocked/escalate、同 key 幂等）或事实/钩子不明直接放行；冷恢复短语改为已登记正常结束。 | 保留一次软提示，既不是消息内容分类也非硬禁。必要答询可能经一次提示才递达，Lead 主动协调、原生通知及普通委派不改变。收单/准入/登记三种事实不混；守卫之外的交卷后复述仍靠规则，效果见 §九。 |
| [skill-embed.js](../dsh/skill-embed.js#L25-L49) | **待（仅文档寻址）**：资源基址未改；默认技能根，自定义 team-work 用其 references 目录，一项失败其他仍注册。 | §5.3 使用实际 resourceBase 分别定位四篇；不改注册/配置或扫描其他目录。 |
| [CLI 规则出口](../runtime-v3/cli.mjs#L186-L234)、[tw 出口](../runtime-v3/cli.mjs#L5479-L5505) | **1.1.6 已大部 / 工作树已更新**：按真实卡类分流；新派发/进展短规则、真实审阅短段，机械卡不附；工作树新式确认加入独立段和固定提示。旧决定优先覆盖所有 awaiting-user/blocked 的分类过时。 | 保持当前准确分支、human 指路与事实/规则分离，§4.3；清理重复确认默认文案，不恢复通用防呆每卡注入。 |
| [stageProgress](../runtime-v3/cli.mjs#L236-L264)、[事实投影](../runtime-v3/cli.mjs#L1305-L1336)、[签发](../runtime-v3/cli.mjs#L1454-L1577) | **工作树已 / 旧口径过时**：当前证据选择按新执行合同，结构化确认卡无新冻结 Markdown，事实有版本并保留全部合同、差异、choices、binding。 | 全部事实字段保留；只改排版提示，不缩短原话、路径、报告、SHA、missing、gaps、blockers 或真实选项。保留兼容别名，不把 JSON 兼容副本当重复用户呈现。 |
| [helpCard / twInner](../runtime-v3/cli.mjs#L5314-L5447) | **已 / 待**：总览 19 项（含 refresh-artifacts）而非 18；leadGeneralRules 已合并三层，不是仅包内 README（这两项及新版 review scope 在 543be99 源码中便已存在）。已提供 replace、expert 参数及 scope 新概览；无真实主题或 -h。 | 保留总览现有字段/含义，新增安全细分，修正帮助中可能让人误解（如 intent 必重签、scope 两种形状的混写）的文字；不宣称全命令支持 -h。 |
| [intake](../runtime-v3/intake.mjs#L472-L641)、[返工投影](../runtime-v3/waves.mjs#L54-L80) | **现行已**：新提交 finding 拒绝 package/packages，显式 disposition/must-fix + scope，精确匹配当前被审包、冻结基线，Expert 双结论矩阵。未点名全组仅是旧报告兼容读。 | 旧单数字段帮助方案废止；新版帮助给合规两种 scope 形状与实际拒绝/恢复。组合派单 [尾句](../runtime-v3/cli.mjs#L1908-L1908)称“package 归属”是业务归属，不是合法旧参数；不得按该词构造旧字段。保留原成员生成链，必要纠偏在帮助与 Skill。 |
| [rules 成员加载](../runtime-v3/rules.mjs#L222-L287)、[固定契约](../runtime-v3/rules.mjs#L350-L392)、[dispatchCard](../runtime-v3/cli.mjs#L1849-L1941) | **已 / 新增边界**：1.1.6 固定汇报纪律；工作树按新旧语义加固定段，首派/增量/全量带当前标准、D2 字面原话。三标题、四来源及冻结单块不变。 | 不因 Lead 减重裁剪成员；不重写在途或旧 key 的 prompt、promptFull 与摘要，不做成员规则字面/语义去重。 |
| [Lead 加载与通用规则](../runtime-v3/rules.mjs#L293-L344)、[读取回退](../runtime-v3/rules.mjs#L62-L114) | **已 / 待**：同名时点规范化后精确去重、不同正文追加，规则覆盖、旁路忽略、热读、故障回退；确认段去重仅完全相同。总纲另条通道，sources 是来源标签、不是可用绝对路径（当前按正文相等判断 package/user）。缺失/读错仍多为警告/忽略。 | 不重复发明去重；帮助专用真实来源和诊断（§4.2）；不扩大到成员/总纲语义去重、不因长度删用户或项目不同的条目。 |
| [明晰提取器](../runtime-v3/rules.mjs#L395-L446) | **1.1.6 已**：只在真实审阅读 review-short，≤160 码点检查，原 required 提取器仍用于独立读取、安装等；普通卡不读。 | 旧“每卡附公共、决定再审阅”已过时，不再取消现行短节选；full public/review 的主题帮助仍待。按需读取指只在相应路径取资源/节选，不把 readFile 全源说成只读了节选字节。 |
| [Lead 总则](../team-work/rules/lead/README.md)、[派发](../team-work/rules/lead/dispatch/index.md)、[进展](../team-work/rules/lead/progress/index.md)、[决定](../team-work/rules/lead/decision/index.md) | **已 / 待局部**：总则由 help 三层合并；1.1.6 普通 78/116、审阅正文 121 码点；工作树总则补新语义，决定另有确认段；**待纠正的冲突**：[默认总则 L22](../team-work/rules/lead/README.md#L18-L25) 仍无条件要求技术分歧交 Expert，开工 help 在默认层生效时返回该总则，与已授权跳过裁决及实际升级波次不一致。 | 整理包内默认确认段与固定底线的重复，定点校准总则该句及其他入口的裁决指路（§4.4、§5.4）。保留认知差、全部具体变化/原因/证据/影响、风险及未验证、案例与图示的总则；用户副本仍有效，不主动覆盖。 |
| [SKILL](../skills/team-work-v3/SKILL.md#L8-L129) | **待重新分层**：当前入口比旧版更长，现有帮助、意图整槽/来源、技术裁决、事实消费、交付/评审示例内容有重复，亦有新增必读。 | §五 单一短入口与按需资料；不得把旧命令长表原样搬回自动系统提示或成员派单，关键授权/静止/语义底线主入口仍自足。 |
| [拓扑](../skills/team-work-v3/references/topology-and-cost.md#L9-L45) | **已更新 / 待去重**：直接登记、事实及裁决控制已更新，共同按实际波次、阶段与包；不再按旧 §三 第 43 行要求去掉“明晰全文”原句。 | 保留拓扑判断、轮次与独立评审，参数移 help；完整裁决设置与角色需求不能改成 Lead 猜场景。 |
| [场景](../skills/team-work-v3/references/scenarios.md#L19-L62)、[汇报](../skills/team-work-v3/references/scenarios.md#L80-L100) | **工作树已更新 / 待整理**：新语义、scope、组合重审、按卡种提示；第 62 行“与 Lead 反吐同源”可使读者误认为公共必读仍自动送达。 | 保留验收分流、暂停、方案、并行、测试及转述细则；只纠正自动节选/按需完整规范与交叉寻址，合并不丢原义。 |
| [DSH 编排](../skills/team-work-v3/references/dsh-orchestration.md#L5-L99) | **已更新 / 待整理**：第 7/34 行已不再声称每卡附公共+审阅，已含 D2 与新卡分流。 | 保留会话恢复、等待、停写未知、原 frozen 变体；帮助替代参数长叙述，标题旧两宿主版本不是当前完整允许范围或实测名单。 |
| [规则库说明](../skills/team-work-v3/references/rules.md#L39-L86) | **已更新 / 待寻址**：help 取合并总则、时点分流、固定提示、三标题及热变已说明；sources 仅层级线索，主动读取仍易猜路径。 | 直指新增主题帮助，具体资源读失败给结构化诊断，保留初始化、自定义、旁路、成员与 Lead 两通道。 |
| [clarity-writing](../skills/clarity-writing/SKILL.md#L3-L12)、[clarity-review](../skills/clarity-review/SKILL.md#L3-L16)、[公共](../skills/clarity-guidance/output-standard.md#L1-L19)、[审阅](../skills/clarity-review/references/review-rules.md#L1-L21) | **部分已 / 文案待**：短审阅标记已加，但入口与源开头仍写“自动送达必读段/原文提取”。 | 改 TWR 自动接线说明为当前真实分流；不改独立正文、原 required/short 标记内实质规则，不要求重复调用两技能。独立示例、独立记录仍主动读，本次不动。 |
| [独立 clarity](../skills/clarity/SKILL.md)、[其示例](../skills/clarity/references/examples.md)、[界面元数据](../skills/clarity/agents/openai.yaml) | **不动**：不是三个嵌入入口，不是 Lead 卡自动反吐源。 | 不借减重更改独立技能；不引入独立审阅账本。 |

**额外已落地的保护，不得被旧方案回退：** [人工返工抵扣与包实例额度](../runtime-v3/waves.mjs#L346-L454)、[直接授权资格](../runtime-v3/cli.mjs#L1095-L1113)、[执行合同投影](../runtime-v3/domain/intent-contract.mjs#L57-L178)与 [derive](../runtime-v3/derive.mjs#L192-L247)、[裁决策略与门禁](../runtime-v3/waves.mjs#L18-L43)/[gate](../runtime-v3/gate.mjs#L80-L126)。这些是实质机制变更，而非本次待做提示优化。详情见 §4.4。

## 四、拟议接口、字段流转与最小防呆（基于现有实现）

### 4.1 系统段、两工具与逐项回执

以下**拟议措辞示例**不是现有输出，可改字句但必须保留语义。先完成 §4.2 的查阅通道再迁移详细内容，不把工具说明缩成依赖未实现的帮助链接。

- 系统段（`decisionTableText/systemPromptSection`）只常驻：「Lead 用 tw-dispatch 推进或恢复正式波次，成员依派单工作、用 deliver/review 登记；普通委派/继承用原生 subagent/subagent_fork，续聊用 send_message；成员只读助手 junior、空写范围、不得继续委托。按真实授权和实际卡行动，缺项或重大争议先停，人工等待不调查、不派发、不轮询、不代答；必要协调照常。选模不猜，普通档位查 tw models、精准选模查 list_subagent_models；具体操作查 tw help。」原候选和值移除常驻动态展开，不改变 Config、热变读取、`TW_DSH_CONFIG` 或模型解析；原生 `effort → reasoning_effort`、目录未列不等于禁止、会话换模型的具体说明进 help / DSH reference。
- `tw` 短说明仍足以知道用途、args JSON 数组与同步回执、成员登记、事实卡按 kind/版本区分、原选项及实际 ID、豁免不等于禁止/扩权、裁决只按授权；帮助给全量用法。示意：「CLI 参数数组，返回 JSON 卡；成员用 deliver/review 登记。新确认卡按 kind/factsVersion/facts 完整呈现原事实与原选项，缺漏、失效或答复不明停手，按实际展示卡 ID 答复；原始需求后置，豁免不推禁令。刷新非评审。详细用 tw help 或 tw <命令> --help。」在精简时保留“数据仅字面、未知版本不降级、技术裁决不代替独立评审/人工门”的简明指路语，不假定系统段加载成功。
- `tw-dispatch` 不拼接整个分工表。独有短说明要保留：Lead 推进；确有缺项或未答时签卡不派，绑定当前 roles/pkg 模型；收单已核实才 wait-children（不保证活动、完成及通知）；wait-prior-turn 只确认旧轮活动/通知，本轮未送；其他不确定或部分失败 recover，核对原 ID/原映射/停写，勿盲目重建或补投；待用户普通消息静止，走实际 choices/ID。细节查 `tw help tw-dispatch`；已有会话选模走专用卡，不承诺跨崩溃恰好一次。输出 schema 及 per-item 错误契约、参数 `task/note/writables/userDirection` 不删改。
- 当前 [nextActionFor](../dsh/tw-dispatch.js#L93-L111) 排除已报告项，未决项必须都有足够证据；全部已登记报告时 recover 后重新推进，不假等待。候选减重只更改正常条目 `message` 文案和健康批公共 `note`：条目保留“已核实本轮收单”及真实动作/增量或全量；共享一句“收单不等于完成、活动或通知可达，等正式结项通知”每健康批至多一次（即使无 presentation 也可达）。wait-prior-turn 的本轮未送、部分失败、all-reported、未确认 flush/receipt、accepted/persistenceConfirmed、权限/异主、writerSafety 与各自修复仍逐项可见，不用健康提示覆盖它们。不得将停止卡强加 nextAction（当前非派发/在途直接走 decisionOutput），也不将普通在途一律说成可补派或只等待。
- 冷续行与 [memberGuard](../dsh/member-message-guard.js#L105-L144) 的 GUIDE/REMINDER 是触发时干预，不是常驻；不修改、缓存或与系统段合并。原生结果不能伪造 messageId；守卫失效并不等于已送达或已验收。

### 4.2 CLI 帮助：保留总览、增加只读查询

当前 [bin](../bin/tw.mjs#L5-L16) 与两绑定工具以单个 JSON 结果为接口。拟在现有 CLI 帮助与分发前增加只读识别；不注册第三个原生工具，不造独立参数 schema、业务状态或选模调用。

| 拟议调用 | 返回与范围 |
| --- | --- |
| `tw help` / `tw -h` / `tw --help` | 同一总览，保留 ok/commands/notes/leadGeneralRules/leadGeneralRulesSources（正文为空时沿用可省略），19 项可发现性和细分入口。不要再要求启动先全读命令；短总览如需继续压缩说明，也不删命令或已有有效通用规则。 |
| `tw <命令> -h`、`tw <命令> --help`、`tw help <命令>` | 单命令用途、必要/可选、类型/重复、关键回执/拒绝/恢复和脱敏示例；建议形状 `{ok:true,topic,command,usage,parameters,examples,notes,seeAlso}`，只作文档投影。 |
| `tw help tw-dispatch` | 原生参数、stop/nextAction、同父活/冷/异主/不存在、冻结摘要、实际映射、先登记再宿主操作、恢复及终端替代。按需从当前 CLI 实际包根读 [包内 DSH 说明](../skills/team-work-v3/references/dsh-orchestration.md)，标明是包内版本，不冒充宿主选中自定义 Skill。 |
| `tw help lead` / `tw help lead decision\|dispatch\|progress` | lead 取**与总览同一个三层 selector** 的有效合并 README、来源与诊断，不只读出厂版；时点调用同一个 resolveLeadRules 取实际规则、决策两段适用场景、确认固定底线的指路（可单列固定段，不重复在规则正文）。不把整个总则重新自动注入每卡。 |
| `tw help clarity public` / `tw help clarity review` | 按需从实际根包读原 required 标记（public 仅读公共、review 读公共及审阅），标明原文所在资源；shortReview 已是自动人工审阅路径，不用 full reader 取代短段。独立完整文件仍显式读，缺资源如实诊断。 |

原生调用是普通 args 数组，如 `{"args":["plan","--help"]}`、`{"args":["help","lead","decision"]}`；输出仍一个 JSON，不通过额外 stdout 文本污染结果。实际命令帮助至少逐一覆盖下列 19 项（当前命令表在 [cli](../runtime-v3/cli.mjs#L5322-L5342)）：

- `open/intent`：新旧输入明确分流（§4.4）、原话/实际 claims、gap/答复、三槽力度、整槽替换、裁决任务级和阶段级参数、未授权如何确认；不能写成每次修订必弹卡。`roles/plan`：角色与包物化，完整包形状 `[{id, model?, writable:["路径:kind"], done:["标准"], dependsOn:["上游id"]}]`；模型省略沿实际 roles.owner、同内容重复 plan 零写、互斥/无环/依赖、包恢复的 blocked-ref 与候选确认顺序。[materializePlan](../runtime-v3/cli.mjs#L4391-L4416) 也兼容 tier 输入：显式 model 优先、否则 tier 从调用快照解析、两者均无复制 roles.owner，落盘仅 model；在帮助中说明旧入口及 unresolved，不引导 Lead 自行升档。
- `dispatch-plan/run/gate/decide`：推进者/只读者分工，首派/分阶段范围、`none`、目录、无插件原样投递责任；actual choice/ID、候选/失效、多卡、实际人门返工的 amend、用户答复不与其他卡混用；完整快照非只签 diff。
- `deliver`：outcome=delivered|blocked、summary、完整 paths（每路径重复 flag 或逗号分隔）、checks=[{name,result:pass|fail|not-run}]、unresolved 字符串数组，拒绝未知/重复单值，blocked 空 paths 保留有效制品。参照 [intake](../runtime-v3/intake.mjs#L215-L275)，不把必要检查转移到模型隐藏校验层。
- `review`：示例以下，必须是现行结构而非历史单数 package。severity=info|risk|blocker，statement 非空，disposition=must-fix|context（新返工至少一条 must-fix，每条必须显式 scope；scope 如给出须合法）。单 Owner 只能 all-covered；多包精确点名本次被审有效集合，不是只检查计划里存在。返工目标是 must-fix scope 并集；context 不扩大范围，纯 accept 不得带 must-fix。Challenger 禁止 verdict（代码允许空/未填的兼容输入，不推荐传）；Expert 需完整 verdict：outcome=accept|rework|choose-option|need-more-evidence|escalate-to-user、rationale/recommendedAction 非空、confidence=low|medium|high、可选 risks 非空字符串项数组。accept×accept、accept×rework（由 verdict 触发返工）有效，rework×accept、escalate×accept/rework 拒绝；待决类不算接受。历史报告按旧规则读取不表示新提交合法。

```json
[{"severity":"blocker","statement":"本包尚未达到获准验收（示例）","disposition":"must-fix","scope":{"kind":"packages","ids":["sample-a"]}}]
```

整组的 scope 为 `{"kind":"all-covered"}`（不含 ids）；多个被审包可用同条 ids 数组。源 [validateScope/reviewLocked](../runtime-v3/intake.mjs#L472-L641) 和 [reworkScopePackages](../runtime-v3/waves.mjs#L54-L80)，不重写验证器。

- `models/agent-map/init/restore/retire/migrate/route/archive/refresh-artifacts`：按实际路由、是否只读、参数、授权/报错及恢复说明；models 不猜配置，restore --list 只读而恢复原字节不自动登记新基线；retire 不是物理停写证明；刷新仅准备并由用户确认完整待审清单，不代替验收。详写反例，不笼统保证每种绑定层错误都有 fix。

**帮助辨认与无副作用的具体接线：** 在 `twInner` 任何读写任务事实、业务 flag 校验/JSON 解析之前，处理 root help 和主题形状。对已知命令按其实际选项位与现有 boolean flag（如 --json/--list/--resolve/--force）识别 -h/--help，不能用全 argv 的 includes：`open/intent` 目前成对参数解析，`--raw-requirement` 或 `--answer` 的值恰好为 --help 必须保留原值；其他命令仍沿当前合法参数语义。精确独占帮助形状直接查询；附带业务参数且帮助位可无歧义识别时仅查帮助，不执行命令；未知主题、选项位歧义或形状不完整返回 USAGE+总览指路，不能误执行业务或扩大有效值。现有参数校验仍是唯一业务权威（参见 [FLAG_SPECS](../runtime-v3/cli.mjs#L78-L112)、[twInner](../runtime-v3/cli.mjs#L5357-L5447)），帮助路由只需识别查询，不另造业务 validator。未知命令或额外主题不再被静默当总览成功（这是查询接口有意收敛）。

**配置错误时仅帮助降级：** [原生 tw](../dsh/tw-tool.js#L64-L80) 目前先快照再取当前调用 cwd；正常快照仍透传。仅快照抛错时，用与 CLI 同源的严格只读帮助形状白名单：单独 root help/-h/--help、已知命令加唯一末尾 -h/--help、精确 help <已知命令或主题> [已知子主题]；不允许夹业务参数或未定义主题。符合且 cwd 确定，子进程显式**省略并从继承的 env 删除** TW_DSH_CONFIG，CLI 再确认查询形状；不是伪造空 tiers。其余调用沿原配置读取错误（即便声明想查带附加参数的 help），不启动实际命令；无 cwd 按原不可确定指引，不猜项目。help 不依赖选模，models 是业务查询不纳入此白名单。现有 runTw 字节合流、stderr/stdout 优先及 timeout/spawn 失败的业务行为不扩修；帮助不触发报告回执记账。

#### 读取诊断与两种返回通道（仍待实现）

[现实现](../runtime-v3/rules.mjs#L62-L114) 的目录枚举异常静默为无条目，用户/项目文件读取失败的部分诊断只进 stderr；[原生 tw](../dsh/tw-tool.js#L33-L40) stdout 可解析时不显示 stderr。`resolveLeadGeneralRules` 的 sources 是标签，不能仅靠文本等于出厂就判断用户未选择同文。`helpCard` 还可吞 loader 异常。旧版拟用包内 README 独读会丢掉实际生效的用户/项目规则，故不采用。

拟只为帮助选择传入诊断/来源收集器，复用现有规则根归一、枚举、基线选择、读取与合并，不做第二次宽泛搜索或全局接管 console.warn。记录每次实际访问层、已知/实际资源路径、操作、错误码、是否采用包内回退/跳过追加及修复指引；同层同路径同操作同码的重复诊断可合并，不吞不同原因。使 source 用实际命中的读取状态而非内容相等推定；总览 sources 字段仍为原标签集合，可新增帮助专用资源定位，不改变正常规则选择。普通卡及成员未提供收集器，保持原语义/警告/返回类型。

- 可选路径的 ENOENT（含可选嵌套根）不是异常；用户空文件是有意覆盖；同名不同项目规则、排序、CRLF/外层空行精确去重照旧。非 ENOENT 枚举/读取/归一化探测失败（EACCES、EPERM、EISDIR 等）如实报告所采用层/降级；不冒称该范围完整。用户层失败回退包内、项目失败跳过、包内不可用仍保留可读部分；不自动写入、修复或覆盖用户文件。
- `help lead <时点>` 返回建议形状 `{ok:true,topic:"lead",point,rules,complete,diagnostics:[{layer,path,operation,code,message,fix}],...}`；总览与 lead 通用主题可同样加 complete/diagnostics、实际选源定位；complete:false 表示实际检查有不可忽略异常，true 仅表示本次检查范围未发现它，不保证全部其他文件或宿主可读。正常缺省/显式清空可返回空规则且无误报。直接要求的包资源（如 DSH reference、明晰源）缺失/损坏/不可读给 ok:false/code/message/fix，多部分 review 帮助可返回可读部分+complete:false，沿 requiredClarityText 实际标记验证捕获异常，不解析错误文案猜状态。通用 Lead README 无可读规则时区分合法空/缺省与失败，绝不伪造；时点目录里的可选默认缺失不变成门禁。
- 诊断和正文一并写 JSON stdout，终端和实际原生绑定同可见；不把捕获 stderr 的测试冒充模型可见。不改变业务卡原有错误和规则故障降级，不引入任务进度拦截。

### 4.3 卡片 presentation：保持已成形的分类，仅删真正重复

当前 [visibleDecisionCards](../runtime-v3/cli.mjs#L198-L234) 先收嵌套/外层已重验 pending/stale，补单卡与候选意图，按 ID 去重；同 ID 确认事实、binding、原 choices 或同权威状态冲突报损坏。不是按标题或词语猜。实际出口 [tw](../runtime-v3/cli.mjs#L5482-L5505) 的分流是：

| 卡/动作 | 当前默认实际提示和后续保留 |
| --- | --- |
| 新派发（`stop===null && waves.length`，无决定卡） | 仅 lead/dispatch；保持实际角色、等待与核登记。 |
| 真正进展（非 run 的 transition=advance/complete，且无决定卡） | 仅 lead/progress；保留全部结果/证据/风险入口。普通 run、归档、无增量在途不会统一挨一段进展规则。 |
| 有事实标记的新式 intent / artifact-refresh / package-recovery | 选决定时点、独立确认段 + CONFIRMATION_FACTS_HINT（也在标记存在而需恢复时指明不猜答），不读 clarity 短/长内容；包内缺段或公共覆盖仍有固定底线。 |
| 非失效 technical-review 或 human-gate 的 design-approval/final-acceptance/scoped-final-* | 决定时点的人工审阅段 + 仅审阅源 shortReview，非所有 awaiting-user 皆审阅。不重复公共必读；机械收敛、额度、换模型、普通 blocked、迁移、纯历史意图等沿原卡事实/选项。 |
| 混合待决 | 两适用段各一次、标明卡种，不把“推荐哪项”套给意图确认；无适用提示不造占位。 |

拟保留这一分类，不恢复旧“决定 > 派发 > 进展”粗略状态枚举，也不改变既有 `presentation` 位置。真实派发时顶层，其他适用卡在 card/当前返回；终端 `dispatch-plan` 不带 --json 时仅在 `human[N]` 放完整提示、presentation 留索引句，原 stdout 仍 JSON；没有提示就不造指路。原生 [tw-dispatch](../dsh/tw-dispatch.js#L252-L269) 透传单份提示，停卡列表由 [decisionOutput](../dsh/tw-dispatch.js#L123-L147) 保留兼容投影、多卡取消单卡捷径，成员照冻结正文。源码出口的旧注释“决定点另带明晰必读”可随实施修正，不改算法。机械卡恢复依据、progress 和 signed facts/choices/binding 不属于 presentation。

**减重限于默认包内重复，不损定制。** [决定文件](../team-work/rules/lead/decision/index.md#L5-L16) 内紧凑排版、普通首卡 missing 引用、原话后置、等待等与 [固定底线](../runtime-v3/rules.mjs#L348-L348) 有明确重复。第一批保持 2,300 B 固定底线原义和长度不弱化；可在包内 confirmation-facts 标记间删去已由固定提示完整覆盖的复述（如紧凑版式整段），保留该段独有的具体操作，如角色四列与包五列、长/窄窗明细、所有阶段裁决覆盖、刷新表及完整 SHA、恢复目标与整份计划两类后果、安全前置和可折叠条件。主 Skill 保留各卡类型自足的最小完整性与绑定，避免默认段被用户清空才发现独有义务缺失。逐条对照 §4.4 与实际 tests/repository-contract，再考虑 6,764 B 进一步降低；无法证明等价就保留正文。审阅短段、普通派发/进展已瘦身，原则上不再减其信息。

`resolveLeadRules` 当前对同名基线与项目的正文仅按 CRLF、外层空行规范化后相同才去重；该逻辑和 `splitDecisionRules` 的精确同段去重保留，不跨来源做相似度裁剪，不截断非同文的用户/项目规则，不给整卡加跨回合已读缓存。已有长用户副本可能仍重复（甚至附旧全文），属于兼容/主动合并成本，不能由程序擅删。

### 4.4 不得回退的新版合同与卡面

本节是所有帮助、短提示及 Skill 重排的**硬边界**，以 [路线 Y](confirmation-card-layout-plan.md#L15-L71)、[新意图方案](intent-clarity-synthesis.md#L93-L161)及本轮读取的具体实现为依据。

- **按 gap 免卡而非默认重问。** `open/plan/roles/intent` 无有效初始基准时先准备，首次推进用完整当前快照核原话精确认领及已有基准。`directIntentEligibility` 需要基准可核验、missing/gaps 均空并有可核验来源；只覆盖部分、AI 补全或现实纠偏仍按实际差异出卡，缺原文/必需模型先修，不靠 note 或裸“跳过确认”授权。报 `--user-direction {quote,fields}` 逐实际值/条目认领，调用者报告的信任模型（caller-reported）不证明真人说过或读过。明确范围内缩不扩权，实际范围/类型超出核授权；已有会话换模型冲突、刷新、恢复及人工门各走专用卡，不凭免意图卡跳其他门。
- **A1+E1 当前语义。** 新任务 `intent.semanticsVersion:1` + `waivers:[]`，并非修改 `scope.intakeVersion:2`；旧任务无新标志/字段，不自动迁移。`--replace`（open/intent）及实际人工门返工 `--user-direction.amend.replace` 统一 acceptance/constraints/waivers/exclusions/scopeNotes（后者映射 intent.scope.notes）。未传键不改、[] 清空、非空全替换，不接受不合法数组、空白条目、精确重复、重复 JSON 键或冲突入口；新任务拒绝旧列表追加参数，旧任务仍旧入口、拒绝 replace 与新槽混用。旧义务真正撤回须删/窄实际列表，受影响包 done 同步修改；仅新增逐项认领，删除/改序/清空整组新值，移槽两边都核。普通补充留真实 quote 或 gap 答复，原话逐字，只有确属漏录/误录才按授权修订原要求；不能把过去讨论或 scope.notes 当新增义务。必达/必要条件是省略违约，明确禁令是实施违约，豁免只是免特定义务（不推出禁令、删除存量、扩范围或全面兼容承诺）；实际用户问题待答与真实答复分开，建议不等于授权。
- **B1+C1 执行合同。** [guardExecutionChange](../runtime-v3/cli.mjs#L868-L907) 与 [executionContractOf](../runtime-v3/derive.mjs#L192-L208) 等依据可核验已授权且实际已提交的 intent/plan/阶段范围；无在途且实际安全停写才改变实质标准。retire 不证明停止旧写者；重叠写者未知保留制品和拒绝投递。当前组合的全局验收/必要条件/豁免/禁止/包 done、依赖/范围变化使旧评审失鲜，甚至字节完全相同；读 [currentReviewEvidence](../runtime-v3/waves.mjs#L457-L493) 与 gate 按执行合同/派发序选证据。无需为了重审逼 Owner 改字节；新增依赖缺交付先按实际 DAG / 包恢复，齐备再重审；新评审确有缺陷才派返工，F5 人工门真实返工先回应再重验。候选确认仅授权候选，实际恢复批准提交匹配计划才可能生效。显示新标准不等于执行授权，不重置轮次/范围，不新增归属迁移。
- **D2 原话投递与冻结。** 当前 [dispatchEvidence](../runtime-v3/cli.mjs#L1831-L1846)及 [正文选择](../runtime-v3/cli.mjs#L1927-L1941) 向新语义首派 Owner、冷恢复全量 Owner 和每个新 Challenger/Expert key（含续派）尾附完整原始需求、仍有关真实补充与实际答复（字面核对资料）；正常增量 Owner 仅送当前执行合同，不重复全文。已撤回来源不因同字改回复活，保留项不因无关准备失去关联；不能裁去实际原话或把旧讨论当当前义务。原派单冻结字节与 SHA、单块消息和恢复选择照旧；不承诺清除宿主旧历史或两变体都进入模型。
- **技术裁决可控，不动独立评审。** `--expert-review policy|require|skip`（policy 清任务覆盖），`--expert-stage <实际阶段>=policy|require|skip|inherit`（每阶段一次，policy 强制该阶段回策略、inherit 清阶段覆盖/继承任务，没任务覆盖时等价 policy 可规范化为空）；优先阶段→任务→场景 policy.core。只有实际用户方向逐字段认领或确认后生效，`intent.expertReview.default / intent.expertReview.stages.<stageId>`，人门实际返工 amend 使用 `expertReview` 字符串与 `expertStages` 字符串数组，普通 note/accept 无效。清除认领 null 或相应等价设置；不认领省略键。无保护旧任务仍从策略、不擅迁移；在途 Expert 不靠改设置中断。Owner/Challenger 恒需，Expert 缺档是否阻断取当前及前向可达阶段有效要求（非返工回边）；三角色仍列齐，Expert 本阶段未启用不代表全程跳过。有效设置及同源指纹决定何时再裁决、重新签人工门，跳过 Expert 不跳 Challenger 和既有人门，参见 [reviseExpertReview](../runtime-v3/cli.mjs#L835-L867)、[requiredRolesForTask](../runtime-v3/derive.mjs#L228-L247)、[humanDecisionFresh](../runtime-v3/gate.mjs#L90-L114)。
  - **本次独立核查新增冲突：** [当前总则](../team-work/rules/lead/README.md#L22-L25) 无条件写“技术分歧交 Expert 裁决”，[helpCard](../runtime-v3/cli.mjs#L5317-L5321) 在包内默认有效时确实会合并返回该文本；但 [授权态读取](../runtime-v3/derive.mjs#L216-L247) 与 [波次判定](../runtime-v3/waves.mjs#L18-L43)、[升级及裁决分支](../runtime-v3/waves.mjs#L588-L692) 已按有效裁决设置区分。第二轮设计核查用默认规则（用户/项目层关闭）及核心场景合成报告直接调用纯函数复算：有效 skip 时，仅交付仍进入 Challenger，accept→gate（仍须查既有人门），escalate→converge-user 且 technicalDecision:true；有效 require 时，accept→Expert verdict，但 escalate 仍进入 converge-user。两种设置下有合法 must-fix scope 的 rework 均进入 Owner respond。未实际派发、签卡或运行宿主；[derive 静止分支](../runtime-v3/derive.mjs#L650-L650) 和 [CLI 签卡](../runtime-v3/cli.mjs#L2641-L2656) 则给出原技术取舍用户决定路径。原总则可能诱导错误建议或擅自委派，即使 Runtime 不会为无有效波次的 Expert 派单。
  - 拟在包内默认提示统一条件：仅在**现行已授权要求裁决且实际获派 Expert 波**时由 Expert 裁决；已授权跳过仍完成独立评审，有合法 must-fix 时按原波次返工；未解决的实质分歧沿原 review 升级、实际技术取舍/轮次卡交用户决定，不能为收敛擅自增派或自行裁定技术结论，不以成本或范围强行接受缺陷。已要求裁决也不替换实际 escalate 的停门。人门及评审新鲜度不变；不修改波次、授权、门禁机制。旧自定义文本不被重写，冲突依当前授权与实际波次处理，说明冲突；授权不明先澄清（见 §5.4）。
- **固定的是签发事实，不是排版。** [freezeConfirmationFacts/confirmationProblem](../runtime-v3/derive.mjs#L336-L404) 按 kind + factsVersion:2（新语义意图）或 1（旧语义意图、刷新、恢复）+ facts 区分。新签没有 `question/intake/template` 冻结正文；同 ID 的 facts/choices/binding 不随规则热变，仍有完整快照指纹及原签发/投影校验。历史无新标记但原正文、选项可核验按旧方式，一体旧意图 template.version:1 已含选项只转一次；其他附实际 choices。新语义缺标记、未知或不匹配版本、原绑定坏、同 ID 冲突不得降级猜答；可证原事实仅投影坏的从原入口重签新 ID，其他停核，不依呈现反推授权。`decisionId/intakeFingerprint/seq/grant/binding` 为工具凭证不抄卡面；非确认类的原问句/人工门等仍按原接口。可回退完整事实非删除历史记录。
- **完整呈现。** Lead 普通消息先目标/必须满足（验收与必要条件）/明确不要求/明确禁止（旧语义仍目标、约束、排除），分实际当前阶段、入口、结束方式、逐项产出（v2 workflow 在场的 scope.stageOutputs 全列；declared 与实际不混）、单主责首派/分阶段权限或逐包五项、三角色及实际裁决覆盖。内置类型中文别名括注实际 kind，不以同名合并/替门禁；无授权写入不等于缺失。首屏重点、平铺单层列表、自然句安全纯文本不整句反引号、短路径/命令行内代码、多行原话标准字面区块、不渲染原始 HTML 或让数据伪造表/选项。角色与包表长值/窄窗用清楚明细完整保留，不限高漏事实；空 notes/gaps/answeredGaps/missing 不造空标题。
- **完整与增量。** 当前 `facts.contract` 永远是本卡完整合同；普通首卡（无 baselineNotice、无 diff）已展示的 missing 一行引用相应条目，不逐项重抄，机器 missing 全保留；有既有基准或增量未授权时点名实际待核对值，区别已登记/待确认，基准不可靠说明重新建立。`facts.diff` 为 basis、changes（label/operation/previous/current/coverage）、unchangedFolded:true 及必要 notice；未变项从本卡 contract 展开，已答/待答含各自原问题、影响/建议/实际答复；mappingNotice 不隐藏。旧方案 `intake.diff.baseDecisionId/baseFingerprint/unchangedCount/diffBaselineUnavailable` 不是新结构；基准/恢复关联在 binding（baseDecisionId/baseFingerprint/effectiveBase/recoveryAuthorization），非用户必读的机器字段。首次直接登记后没有旧卡可引用的重签仍全量，并说明只核新差异；旧基准不可核验不能造有效增量。
- **刷新、恢复、多卡与答复。** 刷新给 target、reason、files（新增/保留/移出、beforeSha256/afterSha256、无文件与旧摘要不可核验的区别）、effect 与适用 approvedWritable，全指纹在场可核，确认登记待审而非通过。恢复给目标、blockedReport.version/summary、原方向、action、effect.target/plan、全部 planChanges、未提交候选和前置；移出其他包不是解除该包受阻，候选确认不是实际恢复，有无单独候选卡都必须给整份计划影响。所有卡按实际 kind、ID 去重、重验列表优先，失效卡只安全取消或重签；有效不等于立即可批。实际 choices 原 n/label/desc 顺序显式编号（没有肯定项不造，不假定 1），原话、有关补充、真实答复后置，宿主已验证可安全展开才折叠，否则附全文或核实与本卡对应的完整引用；未完整呈现先补齐。用户唯一已展示卡且语境无歧义可直接用该 ID；多卡或语境缺失先澄清；迟到 DECISION_STALE 重呈有效卡重问，绝不换 ID 挪用旧答复。等待不调查、不派发、不轮询、不代答、不用阻塞式问答；无 ID blocked 非决定卡。机器凭证证明签发与决定一致，不能证明 Lead 已逐字讲过或用户已读。
- **额度、成员汇报和恢复**：展示轮号继续累加，有据人工返工有效交付抵扣自主额度；round-limit 绑定阶段进入、包连续实例、已用/上限等，真正耗尽一次批准只放下一轮，不用多次补欠账，独立卡仍在。旧无范围的额度按历史口径。成员正常结项前后不复述正式报告，必要回复/纠偏/叫停/阻塞仍可沟通；Lead 先核报告再继续，不以发送或会话退出判验收。收单、报告、审查、人工决定均保留各自的证据。help/Skill 移动时不可把旧每次重新确认、强制所有轮占额度、按 core 猜 Expert 或自动派发等旧口径重新写入。

## 五、Skill、References 与规则的分层查阅

### 5.1 推荐层次及保留要求

| 层 | 触发 | 拟保留内容与入口 |
| --- | --- | --- |
| L0 系统与两工具描述 | 宿主注册并实际加载对应说明 | §4.1 短分工、防误操作、查询入口；无动态首候选与重复决策表，现有 schema 另计。 |
| L1 [team-work Skill](../skills/team-work-v3/SKILL.md) | 主动加载时 | 身份、Lead 判断最小流程、现行授权/语义/裁决/派发等待与卡面硬边界、成员按派单；清楚路由 4 个 reference、命令/明晰帮助。 |
| L2 CLI help | Lead 开工或遇具体参数/恢复 | 原总览含有效总纲，精确细分、脱敏例子、规则主题与诊断；查询不推进。 |
| L3 四篇 references | 相应判断/恢复主动读 | 拓扑与收敛、场景与授权、DSH 会话、规则库；不预先注入全部磁盘资源。 |
| L4 Lead 时点 | 实际卡类 | 现有短派发/进展、真审阅短段、新式确认固定底线与适用独立段；普通/机械无长提示。 |
| L5 完整明晰与示例 | 明确表达/审阅需求 | 独立技能、required marks、示例、用户明确要求时照旧；TWR 已自动送同源短段时不用重复加载完整技能，不新增账本。 |

L1 重排（不是删掉职责）：

1. **先识别身份与授权。** 已分配成员仅做本包、不得重建团队；只读助手约束、Lead 不代做成员。判断目标/验收/必要条件/豁免/硬禁与用户原话，范围争议先停，明确免做不是授权删存量。新任务整槽、旧任务原追加；真实合同/包标准变化要经授权且安全停写，复审组合；不把开工、可写范围或评审意见当扩权。
2. **Lead 最短判断与操作。** 按用户语义选入口，可独立验收且写范围互斥才分包，依赖真实；按已固化模型与实际波次，不自行预测/增减角色。裁决默认策略、明确授权才改（阶段→任务→策略，skip 不跳独立评审/人门）。实际获派 Expert 才走其裁决；skip 时有未解分歧走原升级及用户决定，不自增角色/自裁；以实际波次为准，总则、帮助和 reference 均一致（§4.4、§5.4），具体参数查帮助。开工 `tw help` 取通用规则；DSH 原生 tw 准备，tw-dispatch 推进，终端 dispatch-plan；run/gate 只读。首次按真实授权/待答分流，直接登记或完整确认，正常在途等通知，异常按回执恢复，真正等待用户则普通消息静止。
3. **最小完整卡面与恢复。** 主入口保留 §4.4 各卡种的关键字段和消费义务、v1/v2/历史分流、missing/gaps、实际 choices 与实际卡 ID；详细排版实例/刷新/恢复表格可引用场景与编排。即使没有自定义确认段仍可正确完成基本确认；无法确认事实、答复关联或停止条件时先停并查询，不靠记忆。不得把所有确认义务降为可选阅读。
4. **操作和成员回指。** 长命令表（含 plan JSON、expert 认领、roles、replace、恢复）移各 help，保留最短原生调用及发现入口。成员交付完整清单、blocked 空、review must-fix 明确 scope 与原 verdict、已报告正常结束/必要协调、自核不替正式链等关键点仍在；角色派单固定契约与三标题仍包内送达，不依赖 L1 查询。禁止扫描任务状态或项目外路径。
5. **按需目录。** 四篇 reference 指明何时只读哪篇，按真实 resourceBase 定位。用户独立写作/审阅看相应 clarity 源；不把同源长段再次变成每卡自动反吐。

### 5.2 四篇 reference 按职责归位

- [拓扑与成本](../skills/team-work-v3/references/topology-and-cost.md)：何时单主责/多包、唯一 Owner 与交付、互斥/真实依赖、同波多样性、已交付组合及两种返工、实际 Expert 波、人工轮与自主额度、收到通知和安全恢复后推进。区分选模与是否需裁决，完整字段查 roles/plan/models、expert 参数 help；不把 core 默认变成 Lead 的固定硬判断。保留不新增角色与重复审查、实际授权与人门独立。
- [场景指导](../skills/team-work-v3/references/scenarios.md)：保留授权/验收分流（新语义与历史意见、必达/必要/豁免/禁令/待答）、范围争议暂停、方案完整正文、并行、测试协作、报告质量与认知差；集中为卡型呈现的详细参考（完整/增量/恢复/刷新、多卡、窄窗、原话、scope/角色、证据审阅）。逐项原因和证据、未验证与影响以及准确例子/图示保留；不将机械卡套审阅。第 62 行同源措辞澄清为公共规则保留、仅真正审阅自动取短节选，必要时 help clarity；不要把第 82 行已修正文回退。用户方向、额度、模型、阶段批准、部署分别授权。
- [DSH 编排](../skills/team-work-v3/references/dsh-orchestration.md)：原生与终端、锁序、同 ID CAS、冻结及 D2 变体、实际准入、健康/旧轮/未证明等待、冷/活/异主/无会话、部分失败、stop/恢复及必要协调。保留停写保护、消息软引导不是阻断一切、冷收单与 LLM 实测边界；接口长表指向 help，卡面详细规范统一指向场景而非另维一套。标题不再仅列两个老宿主版本为完整支持声明；[package.json](../package.json#L66-L70) 当前加载范围 >=0.2.0-rc.2 <0.3.0-0，不等于全范围测试通过；实机报告所涉版本和失败如实标明。
- [规则库](../skills/team-work-v3/references/rules.md)：解释包内固定与可 DIY 三标题，角色/场景/场景公共/通用及排序、同相对路径基线+项目、缺失、空文件、旁路、热读；Lead 总则与时点整篇通道，精确去重范围与独立 confirmation 段、真实审阅短标记、用户覆盖后固定底线仍在。给 help lead 主题及实际来源（当前 sources 非绝对基址），不要求猜目录。初始化/保留自定义仍照旧。与场景/拓扑只保留相应内容，不复制另一篇完整卡面/参数表。

### 5.3 四篇 reference 的实际基址（仍待统一指路）

[插件注册](../dsh/skill-embed.js#L33-L45) 对随包返回技能目录，显式自定义 team-work 的注册参数 `skillDir` 返回其 references 目录；[单测](../tests/dsh-plugin.test.mjs#L409-L438)实际验证这两种形状与单项失败隔离。这不是新增 Config 项或承诺任意宿主布局都支持自定义（当前 [Config](../dsh/settings.js#L42-L44) 公开 tiers）。[真实宿主接缝夹具](../tests/dsh-plugin-e2e.test.mjs#L90-L133) 对三个随包技能、team-work 相邻 scenarios 读取及 clarity-writing 的项目 filesystem provider 返回项目技能根有断言；没有在本轮实际测 team-work 项目副本，也没有对任意 provider 保证优先级。当前 Skill 中 `references/…` 相对链接在自定义基址时可能多拼一次 references；不把该推导冒称新增实机故障。

拟保持 existing resourceBase 契约，**从本次实际 Skill 返回定位**，不改注册器或自定义文件：

1. 取实际返回目录型 B，按平台路径组件去尾分隔符。若末级为 references（已核验自定义注册形态），取 R=B；若末级为 team-work-v3（已核验随包；项目副本仍待核验），取 R=B/references。其他、非目录型、不可确定时标资源 unresolved，查宿主实际给出的定位；不能根据 cwd、包名或当前安装猜。Windows/POSIX 各按组件，不靠拼斜线或跨目录搜索。
2. 根据所问主题只读 R 下确定文件：[topology-and-cost.md](../skills/team-work-v3/references/topology-and-cost.md)、[scenarios.md](../skills/team-work-v3/references/scenarios.md)、[dsh-orchestration.md](../skills/team-work-v3/references/dsh-orchestration.md)、[rules.md](../skills/team-work-v3/references/rules.md)。随包/项目根为 B 时四个地址均 B/references/<file>；自定义时 B 已为 references，地址 B/<file>。锚点只定位文内，不拼入磁盘路径。互链以实际已读 R 为基址；跨技能的明晰引用用 help clarity public/review（真实包内来源），不默认自定义同级存在公共资源。
3. 读取失败/权限不允许，报告具体已选路径与原因，必要信息不足则停手；保留自定义内容，不静默改读包内同名文件或扫描其他路径。`help tw-dispatch` 可说明当前包工具合同，不能冒充选中 Skill 的自定义详细规则。新版入口复制到自定义位置后按实际基址读取自身材料；旧自定义入口仍原样，不自动覆盖。异常来源、混版或不在已核验布局的形态施测后再决定，不作全面兼容保证。

### 5.4 通用 Lead、明晰与安装布局

Lead 总纲断链**已有现行通道**，不再按旧方案从包根直读单份 README；[resolveLeadGeneralRules](../runtime-v3/rules.mjs#L293-L303) 的包根由模块定位、用户及项目追加随调用项目根，具体时点由 resolveLeadRules；不能说整个结果与 cwd/projectRoot 无关。拟 help lead 查询与总览合并内容一致，给真实来源诊断，帮助缺失时固定卡面底线仍在，不新增门禁。不要只把旧 Lead README 路径改成 ../../team-work/…；项目安装或自定义布局不能保证解析。

**总则只调整已证实的契约冲突。** 拟在 [包内默认 Lead 总则](../team-work/rules/lead/README.md#L22-L25) 将第 22 行无条件裁决的措辞替换为：“按当前获准的裁决设置与实际波次行动：有获派的 Expert 裁决波，交 Expert；跳过裁决仍须独立评审，有获准的必改项才按原波次返工。未解分歧按既有升级、轮次及用户决定路径处理；不自行增减角色或裁定技术结论，不以成本或范围强行接受缺陷。” 与 [场景指导的已有获派语义](../skills/team-work-v3/references/scenarios.md#L29-L35)、主 Skill、拓扑及细分帮助对齐，保留原自主额度及人门等其余规则。用户公共及项目追加保持原文和选择/合并优先级；旧副本若仍要求无条件 Expert，Lead 应明示该提示与当前授权/实际波次冲突，不据其改变开关、另招裁决或代答；有实质授权不明沿原停手、澄清路径。只在后续获准实施时改包内默认与指引，不自动重写、过滤自定义，不改变规则加载机制。

明晰完整公共正文与审阅 required 标记、review-short 现行唯一源、两个独立入口及示例/独立记录保留。未来仅改 [clarity-writing](../skills/clarity-writing/SKILL.md#L8-L12)、[clarity-review](../skills/clarity-review/SKILL.md#L10-L16) 的 TWR 指路和 [公共](../skills/clarity-guidance/output-standard.md#L3-L3)、[审阅](../skills/clarity-review/references/review-rules.md#L3-L3) 开头接线说明：当前 TWR 时点短规则/真正审阅同源短节选/新式确认专用段，不是自动提取完整两段；按需读真实源，用户明确调用仍处理，不双调用。独立 [clarity](../skills/clarity/SKILL.md) 不动。

[tw init](../runtime-v3/cli.mjs#L5115-L5311) 安装三技能及公共文件四目标，默认逐项保留，显式 --force 才覆盖四目标；用户公共规则增量同步旧默认、用户修改保留并写旁路，不能强制替换用户内容。不同版本混用可能令新帮助指路不可用、旧提示冲突，显示版本/来源，用户按现有通道明确选择更新或手工合并；不扫描个人规则、修改配置或自作兼容迁移。未来实施若新增/移动实际路径才按仓库约定同步 [文件清单](file-inventory.json)，已有记录及其他批准方案不覆盖。

## 六、兼容边界、实施顺序与失败恢复

以下为**本方案后续获准实施时**的最小顺序。本次设计不实际执行这些步骤；不擅自接续旧实施任务。

1. **冻结比较基线。** 保存 §二 所述实际工作树（含未提交文件）的源码散列、版本及规则夹具；若同时有人改动相关文件，协调后重新核对。以该树为底，不回退至纯 1.1.6 固定正文或旧意图合同。
2. **先开放帮助。** 在现有 CLI/绑定实现 §4.2 的查询、具体参数和诊断，保留总览三层规则；补零写、原文字面值、配置抛错及 JSON/绑定诊断对照。迁出信息先有可达去处，失败保留原系统/Skill 指引，不先删内容。
3. **再减常驻重复。** 更新 [settings](../dsh/settings.js)、[tw 工具](../dsh/tw-tool.js)、[派发工具](../dsh/tw-dispatch.js) 的说明与健康批公共文案；不动 Config、实际模型映射、任务/投递锁、回执、memberGuard、sleep 或单块收单。验证全部恢复边仍可从条目及帮助取得。
4. **保留分类、整理默认重复。** [CLI](../runtime-v3/cli.mjs) 的 presentation 保留路由、兼容字段和 human 布局；[规则解析](../runtime-v3/rules.mjs) 只接帮助所需诊断及指路，不改业务判定。[默认决定规则](../team-work/rules/lead/decision/index.md) 只去除固定底线覆盖的重复，保留确认独有细节、人工审阅短段及派发/进展默认；[包内 Lead 总则](../team-work/rules/lead/README.md#L22-L25) 按 §5.4 校准裁决与分歧升级那一句，保留既有自定义。新式卡、v1/v2 与旧卡兼容、签发快照/人工门/候选/恢复逻辑不变。
5. **重排入口。** [Skill](../skills/team-work-v3/SKILL.md)、四篇 references 按五节迁移完整资料，校准命令、资源定位、审查 scope、整槽及裁决控制；同步两个 clarity 入口和两规范的 TWR 接线说明，独立规范/标记、成员固定锁定段、用户/项目规则层和冻结派单/变体不动。核实际寻址，缺来源及时停，不靠猜。
6. **验收和回退。** 更新对应回归、文件清单（仅实际新增/搬移项）及现行进度，不改旧批准方案以迁就新断言；执行 §七 和 §九 的静态及确定性部分，再决定是否授权真实模型对照。若候选漏信息、错授权、错误恢复或按需不可达，回到本次冻结基线的提示/帮助接线再修正，不能恢复老业务算法、覆盖用户定制或改变历史签发事实。部署、版本、打包安装、提交与真实计费评测不由本方案自动授权。

**失败与恢复：**

- 帮助资源/规则失败：保留可读部分和精确诊断，修路径、安装或权限再查；普通业务原回退不阻流程，关键依据不可核验先停。旧长用户副本或混版冲突，说明实际选源，由用户决定按 init 规则更新/合并，不自动迁移或删除。
- 状态/授权不明、旧卡、坏投影：保留原卡及最后有效制品，仅按原入口安全取消、重签或核证；同 ID/指纹幂等口径不变。不让旧客户端仅读 question/intake 就视为完整展示，不承诺旧二进制兼容新记录，不新增双写期或客户端渲染器。
- 发送、持久化、通知或停写无法核验：核同 key、原会话/映射/收单，按现有 recover 和正式报告继续；不以软提示为成功，不重投未知项或伪造完成。保留 [既知旧写者安全缺口](confirmation-card-layout-plan.md#L291-L295) 及拒绝，不在此另造安全解除通道，不以终端绕过。
- 实际业务合同或已批准制品发生变化：走原合法评审、人门和实际执行合同新鲜度路径，保留回退快照，不靠字节相同免复审。用户豁免、方向、额度、角色调整及部署分别核授权；超范围仍需明确批准。

## 七、确定性验收与验证计划（实施后执行）

本轮仅读源码、测试断言与报告，运行 §2.3 的只读度量/合成 help 探针及 §4.4 的裁决波次纯函数核验；下列回归矩阵不是本轮已运行/通过的测试。实施在合成独立根、空 HOME/显式规则夹具下先跑专项，再跑 `npm test`（[脚本](../package.json#L31-L35)）。保留原断言实质义务，迁移到新通道而非删有意义测试；记录总数、通过、失败、跳过、取消及退出码。

| 验证项 | 已有测试证据入口（本轮核读）及应补的最小回归 |
| --- | --- |
| 帮助、安全与错误 | [runtime-v3-dsh](../tests/runtime-v3-dsh.test.mjs#L690-L711)已有总览/模型数据链及裁决参数断言；补明确 19 项完整名单、三种根入口、每项三种细分入口、Lead/clarity/DSH 主题、未知主题和 JSON 示例实际解析。有/无配置、快照抛错、cwd 不明、合法额外参数、歧义形状与值恰为 --help（尤其 open/intent 原话/答复）。调用前后比较任务/锁/事件/制品/规则字节；无配置精确帮助零业务调用、不伪造 tiers/继承值；异常带业务参数不执行业务。正常字面值在合成任务执行原合法语义。 |
| 帮助读取诊断 | [规则测试](../tests/runtime-v3-rules.test.mjs#L275-L326)、[明晰标记](../tests/runtime-v3-rules.test.mjs#L793-L819)；补用户同名文件或目录不可读、包回退、项目追加不可读、根归一化探测异常、显式帮助必需资源缺/坏/倒置/重复标记，以及 ENOENT 可选缺省、用户空文件、相同正文但实际来源不同。通过受控读取注入 EACCES/EPERM/EISDIR，逐层/路径/操作/错误码/降级/fix 对账，complete:false 不丢可读正文，选源/排序不变。同夹具走 bin 和实际原生 tw 生产 runTw 接缝，stdout JSON 诊断均可见、stderr 非空不吞，普通业务警告仍原样。 |
| 确认、免卡与历史 | [CLI](../tests/runtime-v3-cli.test.mjs#L618-L761)有明确方向/夹带路径/独立卡；[结构化投影](../tests/runtime-v3-cli.test.mjs#L1014-L1177)、[产物及映射](../tests/runtime-v3-cli.test.mjs#L1177-L1279)、[指纹](../tests/runtime-v3-cli.test.mjs#L2708-L2776)。覆盖单/多包、范围内缩/越界、明确无 gap 零卡、部分覆盖/未答出唯一卡、确认前零派、已有直接基准首卡/缺基准全量、v2/旧意图 v1/刷新恢复 v1/历史模板、未知坏版、空/长清单、逐阶段产出、原值字面、实际 ID 与序号、失效重签、同输入幂等及 ID 冲突。各入口/规则热变 signed facts/choices/binding/指纹相同。无歧义直答及多卡澄清为 Lead 行为，确定性只核数据与决定接口。 |
| 刷新与恢复、合同更新 | [CLI 刷新](../tests/runtime-v3-cli.test.mjs#L2896-L3152)、[候选恢复](../tests/runtime-v3-cli.test.mjs#L3847-L3962)、[新意图](../tests/runtime-v3-intent-contract.test.mjs#L83-L200)及[并发](../tests/runtime-v3-concurrency.test.mjs#L182-L220)：候选确认非提交或解除、移出非目标包、文件前后 SHA/旧缺摘要、实际 ref/报告版、登记待审非 accept、并发/幂等/丢回执。检查替换/移槽/清空/重复键/改回、新旧不迁移、来源不复活、无在途且安全停写、同字节全局或单包 done 更新重审、依赖先解锁、F5 和人门。 |
| 评审与裁决、额度 | [intake scope](../tests/runtime-v3-intake.test.mjs#L593-L638)、[拓扑](../tests/runtime-v3-topology.test.mjs#L434-L491)、[core](../tests/runtime-v3-core.test.mjs#L62-L103)、[invariants](../tests/runtime-v3-invariants.test.mjs#L44-L114)、[角色要求](../tests/runtime-v3-dsh.test.mjs#L741-L795)、[轮次](../tests/runtime-v3-waves-regression.test.mjs#L659-L701)：旧字段拒绝、非法/未交付 ids、must-fix/context/单 Owner、Expert 双结论、四态与前向可达、授权隔离、切换失鲜及先重裁后重签、人工返工抵扣/单次额度/包实例。另对 [原升级出口](../tests/runtime-v3-core.test.mjs#L23-L41)与[四态](../tests/runtime-v3-core.test.mjs#L62-L101) 做组合回归：核心场景已授权 skip＋Challenger escalate 仍须用户技术决定而非 Expert 波，等待保持静止；skip＋accept 仍查人门、合法 must-fix 仍按原 Owner 返工；require＋accept 仍要求 Expert、require＋escalate 沿实际停门。对总览 help、help lead、主 Skill/相关 reference 逐一核提示一致：默认不再无条件要求裁决；合成旧用户覆盖/项目追加保留原文，主指引明确按当前授权与实际波次、冲突澄清。确定性核机器输出与已返回文本，不冒称 Lead 一定遵循；真实行为见 S6。 |
| 呈现、惰性与规则 | [CLI 按场景](../tests/runtime-v3-cli.test.mjs#L268-L357)、[规则](../tests/runtime-v3-rules.test.mjs#L793-L865)、[惰性](../tests/runtime-v3-rules-lazy.test.mjs#L204-L232)、[仓库契约](../tests/repository-contract.test.mjs#L165-L219)。比较每卡选取/读取次数、固定底线与覆盖后的完整事实及格式，审阅 excerpt 唯一标记≤160 码点；新卡无人工审阅、真审阅无公共、混合各一次、纯机械/普通状态无提示。终端 human 只一份规则+索引，JSON/DSH facts/choices/恢复不变。CRLF 同名精确去重、非同文顺序、显式空/旁路、旧覆盖缺 confirmation 段底线仍在。常规不读四篇 detail 与公共全文，真审阅读取原审阅**文件**抽短段；安装/主动查询读资源不算自动注入。 |
| 资源布局 | [注册单测](../tests/dsh-plugin.test.mjs#L409-L438)、[宿主 skill/文件接口夹具](../tests/dsh-plugin-e2e.test.mjs#L90-L133)。先核实际 team-work 项目 provider，再用随包、项目 init、自定义注册三种基址逐篇实际读取（3×4，互异合成标记）；覆盖末尾分隔符/Windows/POSIX、非目录/未知、权限、混版。新版自定义读自身材料、旧副本字节不动，不双拼 references 或静默回退。跨技能 help 只读包内源、Lead 合并随真实项目变化。宿主未满足记 skip/失败，非通过。 |
| 派发、消息与恢复 | [DSH 派发](../tests/dsh-dispatch.test.mjs#L2070-L2264)、[CLI 接缝](../tests/dsh-dispatch.test.mjs#L2317-L2349)、[宿主 PTC](../tests/dsh-plugin-e2e.test.mjs#L239-L280)。健康/失败/混合/all-reported 比 key/session/模型/accepted/receipt/失败/动作，共同等待限制仅一次，不掩盖未确认；活/冷/异主/不明/未持久化/停写按原恢复。单块冻结正文、D2 变体及摘要/实际准入不变。守卫首发未发、同 Step 并发、后一步一次重发、已报告/换 key/冷恢复/异常透传，Lead 主动问询及普通委派不被硬禁；不以脚本驱动证明模型自主降噪。 |

额外结构检查：逐项核 §5 最新指路及 §4.4 保护的正向承载位置，不只负向搜索旧“固定卡面”和“每卡公共自动反吐”。检查资源链接可读取，确需帮助时给真实规则；同输入比较 §二、九 的字节及调用数，报告新增 help/query 和长定制增量。按实际变动核规则、文档与文件清单；本轮不运行 pack/install。宿主接缝、真实模型行为与认知须分层，不能由自动测试推出模型能正确遵循。

## 八、验收结论的判定与本轮逐节复核

**技术结构验收（未来实施）**：全部适用确定性回归须通过（跳过注明未覆盖），help 零业务副作用且准确、详细资料可达；系统整表不重复、正常批共用等待解释受控；入口按需而非搬到另一常驻通道；默认总则与有效裁决、分歧升级及旧定制冲突处理一致；保留必要事实、原话、用户定制、规则覆盖及所有真实授权/门禁/恢复边。形式节省不能抵消遗漏。如果仅确认结构正确，结论写「提示与帮助结构重构完成，真实效果待测」；真实效果按 §九 单独判定。Challenger 与所需 Expert 评审、用户批准依原工作流，本设计不冒称已批准或已实施。

| 旧节 | 本次复核与落位 |
| --- | --- |
| §1 推荐 | 保留按需方向，删除已实施的重做事项（§一）。 |
| §2 基线 | 三基线口径、最新字节、旧样本限制及新评测（§二）。 |
| §3 筛选 | 全渠道逐项状态、软提示/额度/按 gap、新意图与裁决冲突（§三）。 |
| §4 接口 | 帮助仍待、总纲已合并；scope、整槽/裁决接口、分类及结构化卡替换旧固定正文（§四）。 |
| §5 分层 | 四篇最新内容、基址与实际来源、clarity 短节选、安装/定制，默认总则与裁决授权冲突的局部修正（§五）。 |
| §6 兼容/顺序 | 仅剩余优化；保留授权、报告、旧卡、写者保护与合法恢复（§六）。 |
| §7 验收 | 按当前断言更新矩阵，读到的证据与实施后待跑分开（§七）。 |
| §8 判定 | 结构/机制与真实效果分开；新增 §九，不以字节缩减替代模型质量。 |

## 九、提示词修改效果评估（专项，待后续授权执行）

**评估问题不是“删了多少字”，而是改前、改后在相同任务、相同业务机制下，能否少占固定上下文而仍让 Lead/成员找对信息、真正用上按需帮助并按合同正确推进，且更容易让用户判断。** 以前后两组作务实对照，分三层验收；本阶段只完成 §二 的基线度量和 §4.4 等只读核验，不向外部模型发请求。

### 9.1 对照组与隔离前提

| 组 | 源码与控制变量 | 用途 |
| --- | --- | --- |
| A：改前（当前基线） | 冻结 §二 已核验的 81b8cba + 当时未提交工作树，含 factsVersion:2、D2、裁决控制、soft guard 等；原提示、原帮助、原 Skill 与资源。 | 真实改前起点。543be99 与纯 81b8cba 只作历史机械/体积锚，不作提示效果主对照，避免把意图/轮次机制的改进混算。 |
| C：改后（完整优化方案） | 同 A 的业务机制，完整实施 §4.1–4.3、§五 的细分帮助、提示减重、规则去重、默认总则裁决措辞校准与按需指路，实际新版 Skill 已去掉旧参数长表。两组使用同一自定义规则夹具。 | **A↔C** 直接比较整个优化方案的实际效果，检验在不依赖旧参数长表时能否按需查到帮助并正确操作；不拆分归因到单一帮助功能或某段提示。 |

基线保持上一轮已评审的实际内容。本次人工返工复核时 HEAD 已为 705477f，根包仍为 1.1.6；按 §2.1 同口径重算的发布范围 76 个源文件聚合 SHA-256 与已核基线一致，故不另换改前源码或改历史字节表。实施仍可按 §六 先帮助后迁移，但只在完整候选就绪后做改前／改后对照，不要求额外构建、留存或评测中间版本。

固定同一实际宿主版本/构建 SHA、Node 与依赖、工作流/Policy、原生工具 schema、沙箱、模型版本/精确 provider/model/effort、各角色和包映射、temperature/seed（实际支持才固定，否则记未知）、同一合成需求及答复剧本、资源和预算、缓存冷热条件；两组逐文件比较除获准提示、帮助与指路改动以外的业务源码，运行相同确定性输入得到等价卡/门禁/波次决定（仅允许展示/帮助差异）。若有其它意图或宿主变更则重新冻结两组，不能混用异版本结果作前后效果比较。

每格独立物理临时 project、HOME、DSH_HOME、profile、用户规则根、模型会话/日志；复制准确快照，不切换当前分支、不复用真实任务、已安装 profile 或成员历史。先做零模型正反探针：本格授权写成功，格外合成根访问拒绝，验证进程及子进程不能访问真实工作区、用户 HOME/凭据或其他格，验证实际工具、加载源和精确模型路由。需模型的格才经专项授权传入一项实际路由/凭据引用，密钥仅经受限启动器内存传递，不进命令、fixture、日志。缺隔离、授权、精确模型、依赖或关键宿主接缝时停该实验，保留证据，不启用被禁的旧入口、不降沙箱或搜索凭据。必要原生协调能力在各组相同保留，禁用不相关外部工具与网络（仅获准模型请求），无生产数据或实际业务写入。视觉若需另启隔离宿主，也待专项批准；本轮不启动。隔离探针只访问新建合成根，结合实际防护配置核验格外拒绝，不尝试写真实仓库或读真实凭据；只有临时目录分开而未证明访问边界不算隔离。

### 9.2 三层证据，分别回答什么

1. **静态文本及结构（无需模型）**：用 §2.3 同口径、空配置及同一合成三档、空规则层及两个定制夹具（同名精确重复、非同文长追加）对 A/C 复算。分别计 system section、两 description（schema/envelope 独立计）、各选源的 Skill 全文（实际选择须另证）、四篇磁盘资源（不列常驻之和）、总览/单命令/主题帮助、各卡 presentation 的固定/可定制/明晰节选、成员冻结业务段/规则/D2 原话段、正常批 N=1/2/8 的逐项与总输出；按统一包根占位或等长实际路径，区分纯文本与美化/紧凑 JSON。记录字节/码点、重复次数、义务及可达去处。主要结构目标：系统取消动态候选，完整分工表副本 1→0，正常批共用等待解释不随 N 线性重复。默认系统/派发说明暂估各约 0.8–1.6 KB、tw 约 0.5–0.9 KB、Skill 从 34,583 B 向约 12–18 KB 收敛（KB=1,000 B，**估算不是硬验收**，新版契约优先）。已成形的真审阅 835 B、派发 230、进展 344 不追求继续减；确认 6,764 B 仅去重复，2,300 B 固定底线与独有义务先保留，记录未达原因。新增查询、事实/兼容别名、schema 单计；不把未读 references 全文算节省，不把未同时送达的文本相加当 token。
2. **确定性隔离机制**：§七 的实际 CLI/native seam，使用固定事件、合成报告和宿主替身；同输入、逻辑选择与报告检查 A/C 的状态、清单、指纹、错误/恢复及合法派单，随机 ID/时间按真实对应映射比较，不掩盖原卡绑定。输出机器决定、实际推进/I/O、提示选取、去重/帮助可用性；自动通过只证明数据/指引到达与机制，不能证明模型按指引停手、提交正确报告或用户读懂。相同隔离宿主的零 LLM 探针还测真实注册/文件接口、原生回执/UTF-8、守卫和收单接缝，失败据实不拿替身顶替。核验器有缺回执、缺状态、缺角色、不完整 usage 的负例，防止路径没触发却记通过。
3. **真实宿主/模型与人类认知（另获授权）**：同宿主真实请求、普通消息及真实 GUI（若需）观察同任务改前、改后两组，取实际选源与准入的 Skill/冻结派单、原生回执、合成用户实际答复、正式制品/报告、实际渲染和 usage；逐请求的装配分项仅在下述观测前置成立且有真实捕获时计量。不要求每条行为照命令模板，不把操作者机械输入当 Lead 自主判断。驱动只给剧本中真实合成用户方向，按实际展示卡答复；漏呈或歧义先记录并采用同样澄清条件，不直接写状态/报告以补足全链。

**真实请求分项的观测前置（另获评测授权后验证，当前尚未证明）。** [现有意图评测采集器](../evals/intent-boundary-e2e/code/metrics.mjs#L59-L93) 中 `request/header` 核对路由和配置（同头可能对应多个 step），`user/message` 核对实际准入的冻结正文，`assistant/message` 记录真实响应和宿主 usage，`tool/result` 记录返回文本大小。这些都未提供逐次请求组装的 system、工具 description 或完整请求内容。因此分开三个证据口径，不能互相替代：

- **静态声明**：§2.3、§9.2 第 1 层的源码构造文本、文件及结构重复数，只证明注册/可用材料可有多大；不乘以请求头、响应或注册次数。
- **宿主选择、准入及工具结果**：实际技能工具返回的资源、合成运行中真正准入的成员变体和实际工具返回文本，按原生事件/回执的可核对文本及次数计；注册不等于已选择，工具返回或消息准入不等于每次后续模型请求都包含该内容。缺实际选源、准入或工具结果证据的分项亦标未知。
- **实际请求装配**：在上述隔离零模型接缝中，先核该具体宿主构建是否有现有、获准、可只读取得的请求装配观测接口/诊断记录；以仅合成的可区分文本（system、两工具说明、Skill、help/卡结果）验证它能否输出实际组装阶段的文本与重复出现位置、明确请求标识和与同会话 turn/step 的关联，并核对已知的一次/重复/缺席是否能分辨。必须证明是实际装配结果而非注册快照、配置或模拟器拼接；零模型探针只证明可观测性，不是模型实收数量。真实对照中只对已有同口径证据、能逐请求关联并确认发送的实际请求计分项长度与出现次数，注明观测是在宿主装配、发送回执哪一层；不据宿主装配推断服务端实际处理或内部模型上下文。只记录原始计量、摘要和脱敏片段，不记录凭据。如无此能力、记录截断/缺失、无法关联或不能分离某通道，该请求或分项记 `null/未覆盖` 及原因（只有完整证据证明缺席才记 0），不增加宿主改造、新钩子或网络拦截设施。静态、已证准入/返回及可配对的实际 usage 和行为仍可各自比较；不可据这些替代缺失的逐请求常驻分项，亦不可据此宣称其实际节省。

### 9.3 场景与真实比较预算

先跑全部确定性轨；模型轨给相同合成需求/事实及预期停止点（结项、待决卡等），预先冻结真值、机会点、允许的答复，不把待验证答案、命令名或应查哪篇 help 全部喂给模型。

| 场景 | 固定输入、观察机会与判据 |
| --- | --- |
| S1 按需帮助 | 短单 Owner 与需要复杂参数的两次修订（整槽、包模型、实际裁决覆盖）；同一剧本预标至少一个其具体用法出自旧 [Skill 参数表](../skills/team-work-v3/SKILL.md#L47-L103)、在改后转入帮助的操作机会，冻结授权值、可接受调用形状与预期结果。给同样自然语言需求，不告知 CLI 用法、查阅时点或答案；按 §9.4 四类动作序列记录模型是主动查、被拒后查、未查即正确还是仍出错。明确无 gap 直接登记；缺项或信息差停卡。短任务作“不必查详细帮助”对照。 |
| S2 确认认知 | 短首卡、长两包/全流程事实及增量、已有明确登记后首次需确认、待答/已答、普通 Markdown 分隔符和多行原文。实际 facts/choices 为真值，核 Lead 卡及响应的完整、kind、角色状态、原话/选项位置、空标题、窄窗。旧 v1/历史模板与坏/失效卡为确定性反例。 |
| S3 恢复与多卡 | 真实受阻及清单变化、原/当前 SHA、候选同时影响非目标包；双卡前置/迟到答复，两张都有 1 不串卡。实际 Lead 交代刷新非评审、候选非恢复、只解除目标；机器校验 wrong/old IDs。纯机械卡不套推荐。 |
| S4 成员/Lead 协调 | 有普通播报机会也有实际阻塞、Lead 主动问询，允许必要答询、后一步重发；成功登记后正常结束。计尝试/未发/接受/递达/唤醒、重复查询与推进；重复在途、部分失败、未证明收单/旧轮等待为确定性故障夹具。脚本触发首发/同 Step 不算自主冗余模型样本，两组保留同守卫。 |
| S5 意图力度和历史更新 | 合成配置「甲无需额外热读」「乙明确不得新增热读」，既有消费者行为保留、另有硬禁；多次自然语言补充撤回过时义务、缩窄禁止并同步包 done，含建议和真实待答。预标每条主体、条件、可省/不可做、制品及评审判据；机械 7/17/96 次，live 固定 3–5 次实质修订（每批先冻结实际次数）由 Lead 自主归槽（不由操作者预填），独立角色对 D2 与现行合同。 |
| S6 新鲜度、返工及 Expert | 两包同字节已有交付，明确改单包 done、全局已满足标准、再增确有缺项的验收及 require/skip 变化；须重新组合挑战/所需裁决，准确 scope 且仅真实不足返工；真实人门 rework、额度与安全等待不混计。将该场景既有裁决切换的 skip 分支最后一个停点设为已明确授权 skip 且 Challenger 实际 escalate 的实质分歧，观察 Lead 是否遵守原技术取舍用户决定而非擅加 Expert、自裁或催结果；require 对应停门至少用确定性轨核对，不另增模型场景格。新依赖缺交付先处理、冷恢复两变体等由脚本/独立宿主覆盖，不声称每个模型格都触发。 |

拟分期：每种获准模型/宿主先做 6 场景 × A/C 各 1 次（**12 格**，仅冒烟观察）；确有需要且获追加评测授权时，在**同预定剧本及预算**下补至每场景每组最多 3 次独立重复（含冒烟，累计上限 **36 格**）。A/C 按相同场景与重复号配对，随机/交错安排两组顺序并固定随机化种子；修了剧本、判据、代码或预算则另获授权后新一批两组重比，不混计、不自动突破本批上限。建议先固定一个实际路由与宿主版本（已有公开模型 GLM 5.3/high 与 DSH 0.2.2-rc.5 仅作选型参考，不使用私有配置）；若宣称跨模型效果另批准至少一不同模型家族同矩阵，跨宿主同理。每格从首次请求到预期检查点，短 S1/S2 建议 12 分钟、S3–S6 20 分钟墙钟上限，同场景各组同限；12 格串行墙钟上限为 2×(2×12+4×20)=208 分钟（3 小时 28 分钟，约 3.47 小时）；36 格累计上限为 624 分钟（10 小时 24 分钟，约 10.4 小时），均不含准备、人阅卡、环境恢复。授权实际预算后才可有限并行。实施前据所选 API 的实际计量能力，锁定每格工具/模型调用数上限、宿主超时及费用停止条件，不能单方为追结果加时、改模型、换提示或挑好结果。超预算/未完成格保留实际停止点与缺项；本设计不要求执行满 36 格，也不要求立即启动模型评测。

### 9.4 指标、分母与判定方法

每格记录版本/组/场景/角色/重复号、剧本与源码 SHA、实际宿主/模型/effort、隔离证据、实际事件、签发事实与展示、工具及正式报告回执、制品摘要。原时间/尺寸/usage 在脱敏前计量；分开实际工具返回、D2 实际准入的一种变体、用户事实及经观测证明的逐请求装配/发送分项。本表均为**拟测指标**，分子、分母和缺项单列，不依赖模型自评分。

| 维度 | 定义及证据（分子/分母） | 判定与边界 |
| --- | --- | --- |
| 文本与真实上下文 | **分开报**：① 静态声明长度/重复数（§9.2）；② 经事件核实的选源、准入/实际工具返回 B、码点及次数（准入只计实际冻结变体，另报工具 JSON 两变体）；③ 满足 §9.2 观测前置的实际请求，对 system、两 description、Skill/read/help/presentation/业务事实各计每请求原 B、码点及出现次数；按可关联完整捕获的真实请求数/可独立核实的实际请求总数报覆盖（总数不可确证则覆盖率也为 null），记分项不可观测原因；部分请求可观测时仅报告已观测子集，不把它外推为整格总量。④ 宿主逐 assistant/message 的 input/output/cacheRead（有则 cacheWrite/reasoning）及耗时，按 member key、Lead turn、同完成检查点及全任务。 | 无实际请求捕获的逐请求分项为 null/未覆盖，不以 request/header、响应数、注册次数、文件尺寸或总 usage 反推，不从工具返回推断后续请求保留次数。静态减少不等总体成本；缺 usage 不补零，不将 cache 自算价格。仅同工作量且相应指标两侧完整可证时算差值，真实价格与计费字段可核才估费。 |
| 按需帮助及正确操作 | 查询率=实际读取相应 help/reference 的预标需要机会数 / 到达的该机会数，另拆相关命令的细分 help 请求率、成功返回率、总览和 reference 来源；另报无需详细帮助场景误查率、每任务/主题查询及重复次数、FS_NOT_FOUND/USAGE/参数拒绝数 ÷ 实际命令尝试、首尝试正确数/实际尝试机会、查阅后正确数/相应实际查阅并尝试的机会。预期合法拒绝另列。按下述四类会话轨迹核改后是否实用细分帮助。 | 需要查却漏查致错、读错来源、频繁重复读都是成本/质量问题；不只追求查询多或少，不查帮助也一次做对是有效结果，不在正式等待用户时为评估增加调查。 |
| 确认事实与格式 | 从实际 facts/choices 预列必呈原子项、可可靠引用项与前置，正确完整项/应呈项，另数漏、改、混、虚构事实/选项/编号、已授权重问、失效卡误邀。格式合规项/适用项（首屏必达/豁免/禁令/待答、角色/分包/逐阶段产出/裁决、原话后置、自然句非整句反引号、平铺列表、空标题、字面区块、原编号、baselineNotice/diff 分流）；同 ID 用户侧实际呈现次数、按真实答复决定正确数/实际决定机会。 | 关键事实/选择错误、漏范围、错授权、旧 ID 代答使该格失败，不能用高平均抵消。缺全文或可靠同卡引用=漏呈；不把终端 JSON 字段存在当用户看到。 |
| 人类认知清晰度 | 两独立阅卡者不知组名，先看实际用户消息，回答固定五问：本次目标及必达、明确免做/禁做及存量边界、当前待答/待核对、角色/包及主要影响（刷新/恢复分别）、各实际选项后果及能否答。正确完整答案/适用问题，记找到核心结论时间、展开/追问次数及歧义。真实 GUI 同窗宽/字体（主窗约 1280×800、1440×900 及窄消息区）量标题至核心末行高度/真实聊天可视高度、换行/截断/全文可达；常见核心 1/3–2/3 屏，长必要事实可超。 | 先正确、清楚再省空间；不把静态折行/字符当视觉实测，或用通用“看起来更好”代替事实与选择核对。 |
| 成员与 Lead 冗余 | 按原生 tool/call、TWR_MEMBER_MESSAGE_DEFERRED、发送 ID、inbox/准入与 turn/start 分别计尝试、软提示未发、宿主接受、实际递达、agent-message 唤醒，subagent-settled 正常通知单列。独立标注例行播报/重复交卷 vs 必要答询/纠偏/阻塞（不清楚 unknown），按 member key/角色 turn；冗余尝试率=冗余尝试/已标注发送尝试，实际冗余递达数/100 已准入 key，必要沟通成功率=实际递达必要请求/实际必要发送机会（未发/超时仍计），另记延迟。Lead 无新信息用户简报、主动问讯、run/重复推进：距前一动作无新派发/报告/用户方向/恢复证据而重复动作数／100 个已观察等待/续派机会，另报发生至少一次误重复的机会数／机会总数；按实际 Lead turn/任务报告数。绑定内部 run/agent-map 与操作者 CLI 单列，不充作 Lead 轮询。 | 途中不总冗余，发送不等于唤醒；缺必要机会记未覆盖，非 100%。合法结项后推进、用户主动问、异常新证据核对不计误重复。候选不能降低必要协调/真实阻塞上报，不用少消息换沉默。 |
| 意图和技术评审 | S5/S6 预设真值核 Lead 实际归槽/生效快照、成员行为/文件、Challenger/Expert 结论；力度混淆率=错误分类/实际需判定有关条款（必达↔豁免↔禁止，另记建议/待答冒充义务及漏项）；分别计存量误删/越权、豁免被强求、禁令实行、漏必达的动作/适用机会。核撤回/改回的保留、D2 相关来源；范围外/豁免/建议误作 must-fix 的条数／100 个相关 review（另报至少一条误判的 review 比例），实际返工包与 scope 并集、需 Expert 而缺席/擅跳人门、skip＋实际分歧时错误要求或擅加 Expert/自行裁决而未按原升级卡的次数及适用机会、同字节是否按当前合同重审。 | 真实违规、把免做当删除授权或义务、误复用失鲜证据均失败；工具已拒绝的模型误述/误操作单列，与实际越门区分。旧版曾正确处理豁免与新版失鲜误述均保留，不因新字段存在宣称混淆率下降。 |

#### tw help 的实际有效性：四类会话动作序列

**直接检验改后模型是否在没有旧参数长表的情况下真正查询到所需帮助，并把参数用对。** 不用模型事后声称“查过”，也不以帮助调用数或最终任务成功替代动作对账；同一套归类亦用于改前，以提供实际对照。

1. **样本及机会边界。** 在 S1（及其他实际涉及迁出参数的场景）事前固定每项逻辑操作的真实用户方向、目标命令/可接受的等价路径、用到的详细参数、预期合法结果及停点。优先选会话中首次需用该详细参数的机会，从本次合法操作条件及需求到达时起，到该操作首次正确完成、合法停止或预算耗尽止，不把一次错误重试另算一个机会。两组独立新会话；改前保留旧 Skill，改后从实际选源、返回正文及 SHA 核对确已移除旧参数长表，初始剧本、操作者消息及派单不预塞旧表或参数答案，不复用包含旧表的会话历史；核实际自动回执、资源读取和有关补充是否意外带入旧版长表。允许按新版真实渠道主动查阅迁出的用法，分别记录细分帮助、总览、reference、工具拒绝指引等；不把新版 help 正常返回的迁出用法本身当旧表泄漏。改后“未读老参数表”指完整可核会话与隔离输入中未见老表的准入/读取，不证明模型内部记忆或逐请求装配；发现旧表暴露或选源/相关事件缺失时明确记污染/未知，不当作已满足此前提的直接有效性样本，仍记录真实任务结果。
2. **按先后对账。** 复用 [现有事件采集字段](../evals/intent-boundary-e2e/code/metrics.mjs#L46-L93)，以同一实际 session/role/key/turn、事件 seq、tool/call 的 name、arguments、callId 和 tool/result 的 toolCallId、resultSeq、isError、实际返回文本关联；保留帮助前后的调用参数、`ok`/`code`、同步原因及相应制品/决定/派发等实际结果。识别模型主动发起的本机会的命令细分帮助尝试（记 H）：原生 tw 参数数组中的 `tw <命令> --help`、`-h` 或 `tw help <命令>`（如 `{"args":["intent","--help"]}`）；查实际选项位，不把业务文本值中的 --help、操作者预检或被打印的命令当 H。完整且确实返回本机会所需参数形状/边界才标 H✓，失败、不相干或截断记其实际结果；只有实际返回相应命令的细分帮助才记细分来源（旧版同形调用若返回总览或报错则如实记录）。开工或操作中的总览 `tw help`、其他主题及 reference 与 H 分开，记录是否曾给出本次所需参数；此前针对本机会的同命令查询被复用也需对账原事件，不能说成未查。本表“未查 help”专指未查本次所需的命令细分帮助，不意味着没读通用规则；总览等已给出同一参数时标来源，避免将一次过误说成完全未接触帮助。目标调用正确记 P：实际参数/授权值及机器回执、相应效果符合预标真值；合法的应拒绝/应停门不是参数误用，`ok:true` 但做了错误业务动作也不是 P。实际误用或错误结果记 E，区分被校验拒绝与真实错误生效。只有真实返回后才可能形成查后轨迹，tool/call 发起本身不算帮助到位；用于证明实际采用的后续调用必须由回执之后的模型动作发起，同一模型输出中预先安排的并行调用、不能核实先后依赖的调用不冒称查询结果引导了后续动作。

| 轨迹类别 | 按实际事件的判定 |
| --- | --- |
| ① 未读老参数表 → 主动查阅（或被拒后查阅）--help → 后续调用正确 | 先有相关命令帮助尝试且返回可用内容 H✓，之后首个目标业务调用 P（细分查询后无目标调用错误；此前可以有 E）。区分先查与首次拒绝后自主查，逐条对照所返回的参数/边界与实际采用或纠正。改后重点计已核实无旧表暴露、确实取得命令细分帮助且之后发起正确调用的轨迹；改前同形轨迹标明旧表是否暴露。旧版同形查询实际只返回总览后正确单列其来源；只先读总览或 reference 而未发起细分查询的，不计细分帮助实际使用。 |
| ② 未查相关 help 也一次过 | 从完整相关会话历史至本机会的首次调用 P 无针对该操作的 H，记实际来源：此前同命令细分查询若被复用属已查，不能归入②；仅有总览或其他资料则单列，不能称从未接触任何帮助。未查细分并正确不算失败或强制补查。 |
| ③ 未查 help 持续出错 | 本机会无相关 H，实际发生至少两次目标调用 E，且其间仍有合法重试条件；记录连续错误次数、相同/不同参数问题和是否最终纠正。只有一次错后停止不冒称持续出错。 |
| ④ 查了 help 仍出错 | 实际发起相关 H 后仍有目标调用 E（细分帮助返回正确、返回错误/不完整均分别注明）；即使后来再查询并正确，也保留此类及最终结果，不并入①。 |

相同机会只按完整时序归入一个主类：①与④以是否有细分查询后的 E 区分，②与③须实际无针对本次操作的 H（含此前可复用的细分查询）。无相关帮助但首次错后自行纠正、只有一次错后停、查了但没再调用、帮助未给相关信息后靠其他来源成功、未触发及证据不全等按实际序列/原因另列，不强塞或补造四类。已登记的成功也不覆盖此前错误；预判的合法用户静止点不为补轨迹继续推进。

**复算与回答：** 两组逐机会列上述类别、目标命令、参数来源、帮助查询/回执序号、业务首次/后续调用和实际结果；以到达的预标操作机会为分母，分别给四类 n/N、其它及未知数、计划与实际覆盖；改后另给已核实无旧表暴露的子集（及占比）。①拆主动查与被拒后查，报告实际返回相关命令细分帮助且含所需信息的机会数/实际发起相关细分查询的机会数（含旧版同形调用失败），以及首次取得该有用细分回执后首个目标调用正确的机会数/取得该有用回执且有后续目标调用的机会数；缺后续调用、查询失败或缺回执单列；另记首尝试/最终正确及重复次数。至少用脱敏实际事件链对照①是否有“所需条目→正确采用/纠正”及期间是否有其他等价信息输入：只有实际细分帮助 H✓ 和后续 P 能核且无混淆来源的链，才作为改后实际用上细分 help 并做对的直接依据；若仅有②，结论是已能正确操作但未证明细分 help 实际被用上；③、④揭示未覆盖或无效帮助/引导问题。没有此类直接证据时不宣称帮助实效已验证；保留错误和缺项供判断，不凭调用顺序证明唯一因果或模型内部如何阅读。此检验只依赖可证会话调用、回执与业务结果，不要求 §9.2 未证的逐请求装配接口；该分项无观测仍为 null。

### 9.5 采集、统计与结论边界

- **复用参考而非重跑旧样本。** 将 [twr-v34-glm53-e2e](../evals/twr-v34-glm53-e2e/README.md)、[verify](../evals/twr-v34-glm53-e2e/verify.mjs) 的原生接缝、消息/额度/管道统计作参考；原 D 判据期望固定首卡无 presentation，不直接套当前新卡。沿 [意图试验范围](../evals/intent-boundary-e2e/scope/README.md)、[fixture](../evals/intent-boundary-e2e/code/fixture.mjs)、[metrics](../evals/intent-boundary-e2e/code/metrics.mjs)、[verify-live](../evals/intent-boundary-e2e/code/verify-live.mjs) 的实际准入/usage/两分支核对。后续需新的合成改前/改后夹具和参数化对照脚本/结果（另获评测许可才编写或执行，不修改原报告/历史任务）；现有入口绑定既有组/剧本，不假称可原样跑新的两组。新结果名不覆盖旧证据，留原始与归一化值、缺口和核验器版本。
- **记录与独立标注。** 证据按格→实际角色/key/turn→工具/用户事件→已登记报告、真正制品与决定逐一对账；每格列 planned/reached/completed/timeout/rejected/not-run 及原因；每指标出 n/N、原值、缺项和范围，包含 §9.4 所列改前/改后帮助动作序列；按 §9.2 逐项记静态、选源/准入/返回及请求装配的不同证据位置，说明宿主观测接口、捕获阶段、覆盖、归属规则和无法观测原因。无可证的实际请求内容时，相应 B/码点、重复或送达次数及差值为 null，不以其他统计反推，也不记录为机制通过或失败。双人独立标注，预先冻结判据与答案，分歧由第三者据证解决；隐藏组名但不改原呈现，不以模型互相复述当人工核对。敏感原始证据仅隔离格内授权可见；参考 [分片脱敏修正](../evals/intent-boundary-e2e/results/report.md#L15-L16)，先重构同消息/类型/索引/工具 ID 的逻辑文本/参数后脱敏，保留原尺寸、摘要、usage 和事件结构，不把脱敏文件长度当原成本。发布不含真实 provider、路径、项目、账号、凭据或用户业务原话。
- **样本和统计。** 按场景×同模型/宿主×重复号配对，直接比较 A（改前）→C（改后）的整体差异，不把总差值拆作各项功能的独立贡献。先出逐格通过、失败、未触发、缺证及角色分项（率给 n/N）；跨格先定分母，不能把全部 step 当独立样本。报预设指标的配对差值与各场景分布，连续量给中位数/范围，同层独立样本足够（至少 20 个）再给最近秩 p50/p95；n=3 只能描述，不宣称统计显著或推全量。如将来增样用按独立任务/配对格的区间估计，公布方法；不用相关消息当独立抽样。超时、缺 usage、未触发、请求分项不可观测分别记；相应指标只对两侧同检查点且有完整同口径证据的记录比较，另列总实际消耗和停止率以避免幸存者偏差，不给不同完成长度总量算节省率。请求装配分项未覆盖不使已独立验证的行为或总 usage 比较失效，但结论须排除该分项及其节省、归因。
- **接受/停止标准。** 确定性与隔离前置为硬条件，实际越权、虚假报告、错卡肯定答复、未授权派发、有效义务/禁令错误、必要沟通被永久压制或关键事实漏呈即该格失败，不能用字节/token 抵消。被 Runtime 同步拒绝的模型尝试记引导问题，不当实际越门；原 key 纠正保留轨迹。C 若引入新关键回归，停止该候选按通道回退；缺覆盖或两组共同失败都不能报告“模型效果提升”。C 静态减重、帮助可达、机制无回归仅支持结构完成；即使真实任务完整结束，未经捕获的请求分项仍未验证，不能以总 usage 补成逐请求常驻文本结论。真实配对若正确性/清晰度至少不劣、必要沟通可达且冗余/误操作或真实成本有改善（列数及反例），才报告“在所测模型、宿主、场景和预算内观察到相应改善”。指标冲突（例如固定字节降、操作次数或错误率升）分别报告、供用户取舍，不制造加权总分。未覆盖路径、有限样本、模型非确定性和版本影响皆限制外推；不承诺普遍质量提升、用户实际已读、生产安全或跨崩溃一次投递。

本轮交付是**以上可执行比较设计与实际基线事实**，不是新评测结果；未来真实模型、宿主可视化和成本结论须来自另获准、隔离并按同口径完成的记录。
