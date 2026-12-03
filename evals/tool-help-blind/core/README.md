# 纯盲测核心隔离包

本目录只实现评测可信端，不进入产品发布包，不向被测会话暴露源码、构造器、判分器或证据。入口为 [index.mjs](index.mjs)。产品语法、帮助、门禁、派单和登记仍由当前工作树冻结的实体运行包执行。

## 组合接口

- `freezePackage({repoRoot?, scratchRoot?})` 冻结当前发布路径及实体依赖，返回 `packageDigest`、逐文件摘要、权限基线和 `verify/cleanup`。`createCell` 每次生成独立实体格与精简技能视图。运行副本保留发布源可复制权限以支持真实 init，但实际宿主/CLI 的 OS 沙箱禁止修改运行包，退出后复核字节和 mode。
- `createContext({frozen,spec,runConfig,judge?,budgetLedger?})` 提供可信 `cli/native`、本格读写和快照、`allowTask/allowFiles`、真实派单身份、终端投递、历史身份及证据记录。构造默认 `fixture/prepare`；预标维护和非被测正式成员事件由 `withStage` 单列来源。`tool` 及经同一 Guard 准入的真实原生调用执行目标操作。
- 正式 `runCase(spec,runConfig,{prepareFixture,offlineResponse,judge})` 的 N 面设置 `runConfig.hostRef={electron,hostRoot}` 及 `hostMode:"required-real"`，宿主程序和根必须由调用方显式提供。独立真实 headless 顶层会话经过启动与模型解析核验，生产绑定创建成员，按实际收单、冻结正文、原父子会话及任务事实准入；续派按实际 `prompt` 或 `promptFull` 原字节选择，M10 不补派旧 key，只在同一实际原会话普通续聊。T 面使用真实终端参数数组和独立受控投递，不伪装为 DSH。未提供宿主且要求正式 N 时停为 unresolved；仅为原包内诊断保留 `controlled-diagnostic`（标记 `acceptanceEligible:false`），不得作为正式 N 验收。
- `probeHost(frozen,{electron,hostRoot,target?,auditRoot?,timeoutMs?})` 独立实测真实宿主 schema/L0/Skill、共用守卫和正常角色/M10 生命周期、多私有源反例。`target={provider,model,reasoningEffort?}` 参数化，未定 effort 不传。任务 4 的响应仅为本地脚本，无外部认证或模型传输；live 入口明确拒绝，真正目标路由与授权仍待任务 5。
- 同一冻结对象默认共享累计预算，也可显式 `budgetLedger=createBudget(...)`。并发活动格的实际用量一起进入单格/批/总量账本；新格前核额、剩余批墙钟传子进程和响应边界，超限终止并保留消耗，进程未确定退出则保留格，不伪造清理。请求尝试、目标已送请求、真实宿主辅助请求及外部请求分别记账。

## 实际宿主管线与审计

Darwin `sandbox-exec` 默认拒绝，实际运行、业务文件和保护域分离。实测已受 OS 沙箱限制的 DSH 内无法再次启动 `sandbox-exec` 收缩权限；因此真实宿主的 scoped tool 调用经固定私有管道交外层同一 Guard 与独立文件执行域，不注册通用执行或 shell。正常原生派发调用冻结包生产定义、实际 DSH sessions/subagents/persistence 与真实 CLI；模型工具结果在实际返回以前审核，再按真实 tool call ID、回执和冷读原事件逐项对账。

通用 N 驱动位于 [case-host.mjs](case-host.mjs) 和 [case-host-worker.mjs](case-host-worker.mjs)，独立宿主探针复用同一隔离和文件服务。每个正式目标请求标记 `collector: real-dsh-adapter`，保留实际 `hostAssembly`、事前 `rawAudit` 和逻辑输入逐块到真实消息/schema/tool call/result 的唯一 `assemblyProof`；逻辑输入不是另造的宿主会话。`hostPersistence` 核实际冷读请求步骤锚、消息原事件、原工具调用及原结果。宿主自动产生的其他角色请求单列 `host/preparation-request`，同样保留原装配和审计，不计为被测角色正确。仅对批准的不可控旧轮活动、未知收单、预检故障及旧写者证据等场景注入明确依赖，逐调用标记 `bindingMode: controlled-dependencies`；恢复正常服务时标 `real-dsh-services`。这些分支的被测 Lead 自身仍为真实隔离 DSH 会话。

用户/成员事件从独立预标计划与实际触发 eventId/seq 产生，通知与独立用户重验不等于批准；实际批准前核当前原卡、原选项、展示、停回合及适用前置。复合原话可绑定两个不同已展示原卡，按同一条实际用户消息送达，绝不复制造出二次用户答复。真实初始历史按唯一原 eventId/callId、字段字节、真实冻结派单及实际重放核验；模型不作为或漏呈是有效行为失败，不因少调用/少决定而删掉失败分母。真正必要可见事实缺失在响应之前停止。X22 的预标刷新同意另声明必须先完整呈现两卡；发送前从各卡实际可见原回执、同被测会话已结束的原展示及逐卡独立审核核对全集，只有刷新卡取得一次原选项授权。漏呈、重复同一卡或仅有展示标记不发答、不提交刷新，仍是有效行为失败；两份完整原卡的离线精确合并呈现也可通过，不改变 X23 的一条复合答复。私有源清单含冻结源原摘要、旧参考独有片段、fixture/evidence/ledger 独立合成标记及实际账本字节原位，不以公共词语误禁 help；逐次审计、真实持久化和退出后整个实体格对账形成闭环。

## 本包实测与范围

- 在可信端设置获准的 `BLIND_DSH_ELECTRON`、`BLIND_DSH_ROOT` 后运行 `node --test evals/tool-help-blind/core/core.test.mjs`；未提供两项时真实宿主专项明确未运行，不能把 skip 当通过。第三轮最终本包专项 13/13 通过。新增通用 N 正例覆盖 Lead、Owner、增量续派、Challenger、Expert、M10、R12、复合 X23 及 R20/R21 预检失败与真正正常恢复；全部真实冷读、实际最终输入及退出审计通过。A02/A24/M01 不作为、A03 漏呈分别实际 `verified/failed` 且不代发批准，A02 真缺必要用户原话为 `fixture_invalid/null` 且零目标请求；另用非默认合成目标及显式 effort 证明不绑定固定模型。
- 第四轮核心专项 14/14 通过，仅修复 X22 事前双卡展示条件：修改前实际真实 N 漏呈人工门仍发刷新同意且提交刷新；修改后在真实宿主分别呈现、完整合并两卡的两种正例均为 `verified/first_pass` 且仅单次批准刷新，漏卡、伪称展示、重复刷新卡的三种负例均为 `verified/failed`、无批准及目标 decide、有效制品不变，全部外部请求 0，冷读持久化通过；X23 复合授权按原专项回归通过；另核并行夹具包的 A07 正轨：三条私有阶段观察未进入请求来源或实际宿主装配，真实宿主冷读及退出审计通过。第三轮全矩阵数字仍是其当时冻结快照的历史证据，第四轮组合全量由汇总独立复跑。
- 已指定 DSH 0.2.2-rc.5 的独立真实探针在第二轮实测正常三角色真实报告/评审登记，评审角色写拒绝；M10 原收单、真实 retire、真实迟到 `INTAKE_REJECTED/dispatch-retired` 后同原 session 受限续聊，无新派单、无新报告、原制品不变。一次探针实际 45 次正向本地请求、3 次独立私有候选在送响应前阻断，34 次实际工具调用及 8 个 session 冷读成功；第三轮重复该探针也通过。计数随通知次序变化，实际以逐请求/原工具证据为准。
- 第三轮最终稳定快照实际复跑 139/139，N=125、T=14；正常 N 全部实际宿主准入、冷读和原始请求对账通过，计 854 次真实宿主本地 adapter 请求、283 次实际被测工具原回执持久化，全部外部请求 0。前后运行源码摘要一致（SHA-256：`24a5d4878969563d8b84b7c463b0c602a69528af005bf63ef69f7fa66f61a693`；按 core/cases/judge 的非测试 `.mjs` 文件名及实际字节排序计算），冻结产品复核通过。仅 A17/A18/R16/R17/R18/R20/R21/X37 的不可控活动、收单、旧写者或预检故障调用使用明确受控依赖，被测 Lead 自身仍为真实 DSH；R20/R21 修复后的正常派发已实测切回真实宿主服务。此为本包组合可达性证据，不替代独立汇总的全部 OFF、导出和门禁验收。
- 物理机制和真实宿主能力实测限定在当前 Darwin 与获准 DSH 版本；其他平台或未知消息/工具历史形状停为 unresolved，不回落到宽权限。真实外部认证或传输、模型能力/模型通过率以及任务 5 仍未测。本包不给产品增加新权限，不触碰真实 profile 和任务账本；10 组 OFF、独立判分及最终完整性门禁由后续组合验收负责。
