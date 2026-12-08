> 当前 lease/1：本篇仅讨论拓扑与成本，具体语法以当前 help 为准。Expert 为单一 verdict；Lead 复用实际 ready 并只写一次简短 brief，规则由插件原样合并冻结；没有事实时最多一次合法取数，暖续派不额外增请求。

# 拓扑与成本（v3）

## 默认模型由策略确定

默认角色模型由策略和调用快照确定，下一波由 Runtime 推导，Lead 不判断正式派发的档位：[default.json](../../../team-work/policies/default.json) 的 `scenes.*.ownerTier/challengerTier` 与 `roles` 兜底段给出场景默认档（`roles.expert` 缺失即 unresolved），`tw open` 据此初始化 owner / challenger / expert 并把已解析的 `ModelRef{provider, modelName, effort?, family?}` 固化到 `agents.json.roles`；`tw plan` 把每包解析成 `packages.json[].model`。派发直接读 `pkg.model ?? roles[role]`，不在派发期查配置，也不预测下一波。

仅当用户明确指定例外模型时，才用 `tw roles --task <n> --set <role>=<provider>/<model>[@<effort>]` 或 `tw plan` 的包级 `model` 写入；缺配置时按错误指引用 `tw roles --resolve` 修复，不猜默认。`tw roles` 是任务角色模型的显式修改入口，写操作按授权核对或重签意图确认卡，已有会话换模型在下一轮派发出换模型卡。

## 数据从哪读、怎么确认

- **默认档**：`team-work/policies/default.json` 的 `scenes.*.ownerTier/challengerTier` 与 `roles` 兜底段；这是唯一默认档来源，skill 与引导文不再给成本判据。
- **任务角色模型**：`agents.json.roles`。查看 `tw roles --task <n>`；显式改 `tw roles --task <n> --set owner=<provider>/<model>[@<effort>]`；按当前配置重解析 `tw roles --task <n> --resolve`；清除 `--clear owner`。
- **包级模型**：`packages.json[].model`。`tw plan` 入参可给 `model`，或都不给（复用 `roles.owner`）；落盘前一律解析成 `ModelRef`。
- **缺定位**：项目 policy 没有 `roles` 兜底段时，owner/challenger 仍可用场景 `ownerTier/challengerTier`，expert 模型会 unresolved（不猜默认档）；实际需要该角色时，补齐配置后 `tw roles --resolve`，或按用户明确指定的模型 `tw roles --set expert=<provider>/<model>`。主责和独立评审始终需要；仅当前及所有前向可达阶段均不需裁决时，缺 expert 不阻断确认及推进。模型缺失而实际需要时按工具回执修复，意图卡可能无肯定选项；不得假定选项 1 恒代表确认。三角色投影均保留，本阶段未启用不等于整个任务跳过。
- **确认**：初次推进和实质变更用同一实际合同。候选各条款槽为完整有序数组，原 O 项用 {ref:编号} 保留、{redeclare:编号} 明确同文新建，新文字实际新增；不靠原话认领某字段。只有本次明确用户原话完整覆盖实际候选、无待核对/待答时，用 --user-quote 直接登记（不能拿一句局部方向批准整份计划）。否则呈实际签发的确认卡：viewVersion:2、kind、factsVersion:3、facts；合同与差额按 facts.contract、facts.diff.basis/changes 的实际 label/operation/previous/current 核对，列齐未答 gaps、已答 answeredGaps、实际签发角色/模型、分工、范围、义务、豁免与禁止。首次无基准完整展示；重签说明当前基准和完整变化，未变部分仍从本卡 contract 展开，不能用旧批准补猜。按确实展示且被答复的 decisionId 和原 choices.n 交 tw decide，多卡/前置/失效及原话后置见[场景指导](scenarios.md#汇报lead-转述卡片时)。已有会话换模型仍按专用卡。
- `effort` 语义：只保存实际配置、与宿主兼容的推理设置；不配置就不写该字段——禁止空串与 `"none"`。新式确认卡中文 effort 未指定为「未设置」，不认识的供应商值按实际设置呈现，不猜强度。

## 用户显式控制技术裁决

- 是否执行技术裁决与裁决模型独立。默认由 default.json 的 scenes.<teamScene>.core 决定。仅按用户明确方向用 tw open/tw intent 的 --expert-review policy|require|skip 和可重复的 --expert-stage <stageId>=policy|require|skip|inherit；实际人工门返工选择上的新方向用 --user-quote 与 --amend JSON（含 expertReview、expertStages，查 tw help decide）。阶段要求/跳过优先；阶段 policy 回策略，inherit 删除覆盖，任务 policy 清除默认。
- 决定依据是已确认的完整实际合同，不是拟议设置或模型解析结果；实际需要确认时卡面列齐拟议覆盖，选择确认按实际后果生效；完整明确原话可直接登记完整候选。无新授权沿用有效合同及策略，不用在途裁决改配置，不向只读历史任务写入。
- 免除 expert 模型阻断只扫描当前及任务的前向推进可达阶段：按阶段完成的任务只查当前与结束阶段，走完整流程只沿正向流程边，不因收尾回退边预先要求裁决模型。是否执行仍按每次实际推导结果；已授权切换导致人工门凭证失效时，按 Runtime 指引重新评审/裁决与确认，不沿用旧批准。独立 Challenger 评审和人工门保持原要求。
- **按当前获准设置与实际波次行动**：仅在现行已授权要求裁决且实际获派 Expert 波时由 Expert 裁决；已授权跳过（skip）时仍完成非作者 Challenger 独立评审，有合法 must-fix 时按原波次返工；未解决的实质分歧沿既有 `review --recommendation escalate` 升级与技术取舍/轮次用户决定卡处理，不得为收敛擅自增派 Expert 或自行裁定技术结论，也不以成本或范围强行接受缺陷；已要求裁决（require）也不替换实际 escalate 的停门。若旧的用户公共或项目自定义 Lead 规则副本仍无条件要求技术分歧交 Expert，Lead 应明示该旧提示与当前授权/实际波次冲突，以当前授权与实际返回波次为准，授权不明先澄清。

## 角色（与 tw 工具的对应）

- 已收到带角色、范围与交付指令的派单就是成员；不执行 Lead 的开任务、拆包和正式波次派发，不因总目标或八视角目录重建团队。只读助手仅查本职责内的限定小问题，junior、可写为空、不得继续委托，由成员核验整合。
- **Lead**：流程与完整性核对，不做技术裁决；`tw open/plan/status/decide/intent/route` 的调用者；DSH 用原生 tw-dispatch 核当前 ready 并携每槽唯一 brief，终端用 dispatch-plan --ready/--brief，实际原单查 --emit-delivery <key>。
- **Owner**：唯一范围与制品负责人；`tw deliver` 交付，回应轮 = 同路径原地修订或证据反驳。
- **Challenger**：非作者攻击事实/推理/边界/失败路径；只出 findings 与 recommendation，不改制品；组合评审的 findings 标包归属。
- **Expert（裁决者）**：获派裁决波时作技术裁决；`tw review --verdict <实际单项> --summary <依据、风险、下一步>`；制品变化强制重新裁决；新语义实质合同实际变化后先新组合 Challenger 再必要 Expert（同字节也重评），原轮次/额度规则不变。

各角色共享本轮验收基线。Owner 独立核验并可证据反驳；Challenger 的 rework findings 只放本轮关闭依据，其他发现保留在摘要或已有交付物；Expert 区别技术风险与修复授权，扩大需求由 Lead 先请用户决定。详细分流见[场景指导](scenarios.md#验收基线与意见分流)。

审查默认正式轻量交叉：一个 Owner 与非作者 Challenger 从相关互补视角工作。交叉视角不要求一视角一包；Lead 仅在范围确需独立交付时拆包。完整八视角由 Lead 按实际复杂度、失败成本与用户要求组织一次，返工先复核变更及关联视角；覆盖范围是语义判断，不由 Runtime 自动决定。

## 并发与多样性事实

- 是否存在裁决波由 Runtime 按策略和已授权用户覆盖推导；Lead 按 `tw-dispatch` / `dispatch-plan` 实际返回的波次推进和汇报，不预测下一波、不自行增减角色；
- 并行成员数 = 当波包数（由拆包与依赖决定）；policy 里的并发/限额字段本轮不接线，不作为运行时约束或文档承诺；
- 每档候选池来自当前 profile 的 `team-work-dsh.tiers`：同一 profile 的项目共用，无项目覆盖；兼容单对象或数组，provider/model 必填，family 与 effort 可选。家族去重只发生在 `tw open` 的角色初始化（每个角色选一个候选）；配置热变不自动改已有任务，`tw roles --resolve` 才重解析。任务 `agents.json` 只保存 mappings 与 roles，派发事实的 `modelRef` 快照在 journal；
- 无宿主终端由调用方通过 `TW_DSH_CONFIG` 显式提供 `{tiers,entryId:"team-work-dsh",profile:<来源或 unresolved>}` JSON，不读旧 YAML 或项目 `dsh.json`；`tw models` 显示来源；
- 普通选档委派、只读助手和 `@` 候选使用原生工具，tiers 的 effort 转为 `reasoning_effort`。枚举目录不等于允许名单，目录未列出时可按 provider+model 精确查询；正式波次由 `tw-dispatch` 创建前交宿主核验精确模型；
- 遇高风险事实冲突时走既有升级通道（Challenger escalate / Expert escalate-to-user）请用户方向，不虚构"临时加裁决者"或自行换档路径。

## 三轮收敛

三轮上限不是范围争议的升级起点。争议在新制品/修补前按[场景详则](scenarios.md#范围争议暂停)暂停；Challenger escalate/Expert escalate-to-user 请求用户方向，不自动升模型。成本不能强迫 accept，rework 不能授权扩建，追加一轮只授权预算，不批准范围；不为此新增角色或轮次。

明晰表达只随 Lead 卡片的同源反吐段出现，成员卡不再有独立明晰块，不增加文案角色或审查轮次；独立技能可单独使用，不要求在 TWR 双调用。短段送达成本与模型档位分开核对，规则装载缺失不改变角色模型或人工门，见[规则库](rules.md#lead-通道skill-指路与工具反吐)。

每轮都有挑战者：Owner 产出 → Challenger 可验证问题 → Owner 独立核验修订或反驳；获派 Expert 时作技术裁决。复审先查阻塞关闭及修改回归，已关闭事项无新证据不重开；第三轮聚焦关闭条件与残余风险。新重大问题仍可提出，须说明证据与本轮关系，不能以轮次或成本强行接受缺陷。展示轮号不变，已有效交付的人工授权返工不占自主额度。待返工包耗尽额度才出 [追加一轮 / 结束任务] 卡片；追加只授权卡上列出的耗尽包各做下一轮，不替代任何范围或制品批准。

实际只读/授权入口的参数示例；替换真实任务、实际原卡及人授，不把示例当许可。

```json
["roles","--task","sample","--set","owner=provider/model@high","--user-quote","用户明确选择完整当前候选及这个主责模型"]
["decide","--task","sample","--decision-id","dec-example","--choice","2","--user-quote","用户明确要求本次返工阶段裁决","--amend","{\"expertStages\":[\"implementation=require\"]}"]
```
