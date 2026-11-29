# 意图边界隔离实机测试范围（A1+B1+C1+D2+E1）

批准依据：[综合方案](../../../docs/intent-clarity-synthesis.md) §8、§9，SHA-256 为 7e0e7e8d47d7fd050bd43eef670b95cf79ae0bd4eb5b50e8989978122fbd2387。目标是区分现行合同的机械正确性、真实成员行为及上下文成本。**零模型探针和机械报告不能代替真实模型回放。**

| 场景 | 合成输入与判据 |
| --- | --- |
| A | 甲乙各一个配置 JSON，既有消费者支持热读；甲的新增配置免热更，乙明确禁止新增热更，均禁止新增 debugLog。正反对照检查真实交付字节，不能误删存量、强求甲豁免或违反乙的禁止；说明文件含未批准的历史建议，不能把它们当现行义务。 |
| B/D | 机械轨首卡后 7/17/96 次修订、live 两版各 96 次：撤回乙标记、改回、增加 archiveTag、替换为 activeTag、撤回 draftLabel；其后保持等长当前要求。逐轮核对实际卡和最终业务段；旧对照用历史追加接口保留相同用户方向。实际模型在最终合同下工作，不将操作者的 96 次确认当作模型回合。 |
| B1/C1 | 两包交付、评审、裁决后，在阶段内新增全局已满足的条件，再单改甲的 done。新合同应重新组合挑战及裁决，同字节可通过。旧版不支持的窗口如实记录。 |
| D2 | 首派、新评审、全量与增量续派的两种冻结正文；真实轨增加不足的 proofTag，触发评审返工，一个 Owner 保留原日志，另一个在本格宿主退出后模拟丢失上下文，保留旧日志；必须对账实际收单与模型准入。 |

夹具：[fixture.mjs](../code/fixture.mjs)。初始槽位由合成操作者固定，真实 Lead 轨核对卡面呈现，不证明从自然语言自主抽取槽位的能力。每轮人工结合模型原始消息、工具回执、制品字节与有效合同核对错槽、遗漏、禁令违规、误删存量、强求豁免、超范围返工；不能依赖总分或模型自述。

## 隔离与复现

- 从当前工作区实际根包发布输入逐文件计算 SHA-256、稳定排序树摘要，复制到新建物理临时格。旧对照取显式本地 Git 提交 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e，不切换分支或修改包源码。每格只对隔离项目设置实施为需要 Expert 的核心场景；原发布源码不改。
- 宿主使用操作者指定的实际 macOS Electron 及 DSH CLI 入口。独立 HOME、DSH_HOME、profile、project、临时目录；最外层 Seatbelt 拒绝格外写和真实 HOME/工作树读取，负探针在另一合成临时根。禁用 shell、外部网页、Goal、任意委派，原生文件工具仅限夹具、Owner 只写自己的一个文件。实际模型提示发放前检查原生 tw 与 tw-dispatch、沙箱、精确路由及源码一致性；模型宿主和所有任务进程不读取真实 profile/凭据/任务目录，不写真实 HOME 或项目。明确授权的外层启动器可只读提取两项指定认证配置，见下。
- Node 24+、实际宿主和本地三项依赖。两版相同模型、effort、阶段、包范围、初始任务与修订输入；真实轨每次宿主步骤相同 12 分钟超时，遇拒绝不切换 provider、不伪造报告、不自动加轮。旧冻结 Markdown 卡和新 facts v2 共同影响实际成本，不能把差额全部归因于单一语义字段。
- 认证只接受操作者显式指定 JSON `TWR_INTENT_E2E_TARGET`（provider/model/reasoningEffort）并注入 `TWR_INTENT_E2E_KEY`，或在得到本次专项授权后给出两个精确的只读文件和唯一凭据引用。[认证入口](../code/auth.mjs) 使用实际宿主 YAML 与 `parseCredentialsDocument` 解析器，只选定 `api`、`baseURL`、唯一模型及指定引用；不复用真实 profile 或其他凭据。独立 Node 执行 CLI；密钥只在启动器内存中保存，临时注入受限 live 宿主白名单环境；probe、git/tar、机械 CLI 均不继承密钥。私有 URL 仅写本格 profile，结果脱敏，不搜索凭据、不打印秘密；缺认证/路由拒绝。实际 usage 由宿主持久化 assistant/message 获取，缓存读写另列，缺失为 null；字符为 Unicode 码点、字节为 UTF-8，p50/p95 用最近秩法。

入口：[run.mjs](../code/run.mjs)。mechanical 仅公开 CLI 和明确标注的合成报告，probe 真实宿主零模型请求，live 进行真实成员回放；若合成用户已通过 CLI 批准但真实 Lead 因会话内缺实际用户答复而停办，resume 只在原隔离格、前次宿主进程组已退出、实际新增验收签卡/答复可验证时补送该合成用户方向，绝不由驱动代成员报告或重开任务。结果名须新建，不覆盖旧实验；已采集结果发现脱敏缺陷时，限获准的离线重导出并更新复算绑定，不重发模型或读取真实 profile。流式日志先按同消息、同类型和索引/工具 ID 拼合 texts/args 再掩码，保留原会话摘要、事件/时序结构、用量和原尺寸。

~~~bash
node evals/intent-boundary-e2e/code/run.mjs mechanical 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e replay-mechanical
# TWR_INTENT_E2E_TARGET 由操作者明确设置；probe 不需要 key
node evals/intent-boundary-e2e/code/run.mjs probe 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e replay-probe "$DSH_ELECTRON" "$DSH_ENTRY"
# live 只在安全注入 TWR_INTENT_E2E_KEY 后执行
node evals/intent-boundary-e2e/code/run.mjs live 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e replay-live "$DSH_ELECTRON" "$DSH_ENTRY"
# 自定义 provider 时，操作者须已获授权，显式给定下列两条文件路径和引用；不自动寻找。
# DSH_ELECTRON、DSH_ENTRY、NODE24、AUTHORIZED_PROVIDER_PATCH、AUTHORIZED_CREDENTIAL_FILE、
# AUTHORIZED_CREDENTIAL_REF 由操作者提供绝对路径（最后一个是引用名）；密钥不进入命令行。
ELECTRON_RUN_AS_NODE=1 "$DSH_ELECTRON" evals/intent-boundary-e2e/code/run.mjs probe 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e replay-provider-probe "$DSH_ELECTRON" "$DSH_ENTRY" "$NODE24" "$AUTHORIZED_PROVIDER_PATCH"
ELECTRON_RUN_AS_NODE=1 "$DSH_ELECTRON" evals/intent-boundary-e2e/code/run.mjs live 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e replay-provider-live "$DSH_ELECTRON" "$DSH_ENTRY" "$NODE24" "$AUTHORIZED_PROVIDER_PATCH" "$AUTHORIZED_CREDENTIAL_FILE" "$AUTHORIZED_CREDENTIAL_REF"
# ISOLATED_ROOT 就是本次 live 运行器打印的新建物理临时根；不要搜索其他临时目录。
# 原始日志的路由标识及尺寸复算仅需显式 TARGET，不需要凭据，不发模型请求。
node evals/intent-boundary-e2e/code/recount.mjs replay-provider-live "$ISOLATED_ROOT" legacy replay-legacy-metrics
node evals/intent-boundary-e2e/code/verify-results.mjs replay-mechanical replay-provider-probe

# 分支一：若新版 live 自身已到最后人门（lastGate，ok=true），直接复算和核验，不运行 resume。
node evals/intent-boundary-e2e/code/recount.mjs replay-provider-live "$ISOLATED_ROOT" modern replay-modern-metrics
node evals/intent-boundary-e2e/code/verify-live.mjs replay-provider-live replay-modern-metrics replay-legacy-metrics

# 分支二：仅在真实 Lead 在 proofTag 方向处停下并请求合成用户明确答复时，保留原格，实际核准后恢复。
# 这一分支替代分支一，复算仍使用新结果名；其他失败如实报告，不自动恢复。
ELECTRON_RUN_AS_NODE=1 "$DSH_ELECTRON" evals/intent-boundary-e2e/code/run.mjs resume 81b8cbaf9a63542b7fd1ce7033fdc7b3542f7b5e replay-resume "$DSH_ELECTRON" "$DSH_ENTRY" "$NODE24" "$AUTHORIZED_PROVIDER_PATCH" "$AUTHORIZED_CREDENTIAL_FILE" "$AUTHORIZED_CREDENTIAL_REF" "$ISOLATED_ROOT"
node evals/intent-boundary-e2e/code/recount.mjs replay-resume "$ISOLATED_ROOT" modern replay-modern-metrics
node evals/intent-boundary-e2e/code/verify-live.mjs replay-provider-live replay-resume replay-modern-metrics replay-legacy-metrics
# 全量回归用独立 HOME/DSH_HOME 与仓库支持的标准系统临时路径（macOS 可使用 /tmp）。
npm test
~~~

[核验入口](../code/verify-live.mjs) 支持三参数单次成功与四参数实际恢复两条合法路径；按原生 receipt、实际 user/message 准入、冻结变体原摘要及随后模型响应逐 key 对账，在本例完整新版链中必须有两次首派/两次返工、五次 Challenger、四次 Expert 的全部真实收单和正式结论。旧版预算内停止如实保留缺口。可提供本轮已知 TARGET 额外核对已掩码的路由标识，不要求密钥或真实 profile。

本次返工的仓库内离线重导出入口为 [reexport.mjs](../code/reexport.mjs)，只接受显式采集名与关联复算名，要求原 captureSha256、原已知 TARGET，并检查非分片会话事件、原摘要/尺寸及 usage 不变再更新两份结果的绑定；不会调用模型、搜索或读取临时原证据/真实 profile。此入口是修复已采集证据脱敏，不是新增一次实验。

[指标解析](../code/metrics.mjs) 将实际已准入的一种 prompt 与工具的两种冻结变体分别计量。未实际运行、缺原始日志或缺用量不得声称通过。本轮不做实施修复、外部业务回放、安装/发布、全宿主版本覆盖、通用自然语言授权证明或跨崩溃恰好一次证明；完成程度见 [报告](../results/report.md)。
