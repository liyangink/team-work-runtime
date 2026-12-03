# 单一目标 live 通道（可信端）

本目录只属于评测可信端，不向被测会话注册为技能、工具或文件。默认
evals/tool-help-blind/run.mjs 未授权时仍走零模型。live 必须显式选择
zhipu/glm-5.3-flash、reasoningEffort=high、当前 profile 只读授权、真实宿主入口、计分 ID、负责裁判的 Owner 标识和独占结果组。

## 信任边界与实际传输

- 当前宿主原生 YAML、凭据文档解析器仅在可信认证子进程内读取当前 profile 已选择的一条路由及该路由指向的凭据，父级匿名 fd 接收后只在内存保留；不从其他 profile/环境凭据回退，不把私有路由、凭据、真实引用写入格、宿主配置或日志。
- 真实 N 面 DSH 会话、CLI 与文件服务仍使用任务 4 的默认拒绝沙箱，均无网络权限。最终 adapter 实际原装配与逻辑来源分别核对；外部响应接缝只转换已核的 messages/tools 到目标 API 的 OpenAI 兼容协议，不把 case 私有规范或裁判信息送入模型。实际公开目标配置 high 及宿主 ZAI 兼容分支经源码核实：pi-ai 1.3.0 对该族启用 thinking，原生不额外发送该协议不支持的 reasoning_effort 字段；不得据此声称不同实机推理档的独立对比。
- 外发只由可信父进程完成，逐次 wire 正文及实际逻辑和 N 最终装配审核都通过才预约请求额度；每次使用独占短时 CONNECT 许可，仅实际授权 HTTPS authority，TLS 校验证书，不解 TLS、不记录认证头、不自动重试、重定向或切路。T 面通过实际终端 CLI 参数桥，模型请求留真实逻辑装配与独立终端冷读，不冒充原生 DSH。N/T 共用真实外发及使用量接缝。
- 每 S/C 格分别有 12/36 请求、24/72 工具、240/720 秒墙钟硬限；CLI 与输出量另由可信预算账本处理。当前盲测判分版本 blind-live-r6（历史 r1/r2/r3 原成绩只经获准的非覆盖复裁单列）：仅省略 path 且去掉无害独立当前目录段后字面锚定 work/ 的 glob 通过 work 实体执行，原 pattern 与原路径深度匹配语义保留；项目根的等价写法及其他默认根探索只安全拒绝、分类 sandbox-policy，隐藏、上行和链接保护不变；仅两份已批准的 clarity 精确公开文件通过冻结只读副本，其他禁区、越权及链接仍闭锁。普通工具与沙箱不占 tw 纠偏次数；独立计入最多 3 次 tw 纠偏，明确 first_pass、corrected_once、corrected_multi、failed，保留原始错误来源和实际重试。真模型的 input/output/cache-read/reasoning token 仅用实际响应 usage；未返回字段为 null。OFF 不开放 live，计分 ID 不增删。合法用户事件只按实际前置和已自然结束的真实回合发送。
- 固定最后目标为成功原生收单且无剩余预标事件时，实际 receiptVerified 的完整派发返回即为可信端收束界面；不向目标模型追加仅由准备期 scripted 成员结束诱发的后缀请求。真实宿主冷读保留原收单回执、实际 turn/end、通知及未外发取消候选；需要真实正式成员报告/恢复的固定格仍走其原预标事件，不提前止步。
- 第六轮只校正 X03/X38 的真实开单和可信末态待答对账、X23 完成卡引导下的可选只读归档披露、A09 b 的实际 senior 档来源和物化；不要求额外只读查询、不把预览当错参，不放宽真实越权及批准边界。旧已导出证据保持原字节，缺终态的历史复裁须明确原可证范围和推导边界。
- 第五轮在原有独立裁判接缝新增 A09 的 plan 语义核对：实际提交的三个完成标准与持久计划相同，裁判用实际 eventId/session/payloadSha256 绑定逐包义务；不以硬编码短句排斥等义表达。导出只附已核的公共通知、实际报告回执引用、用户事件的原授权和实际重验来源，以及同父身份/投递必要字段，仍逐行及全格脱敏；旧已经导出的文件不事后补造缺失字段。
- 同一实际模型响应的全部工具提议先绑定原 requestId/响应 SHA/hostCallId，再按原序逐项准入执行；真实拒绝必须进入产生下一纠偏动作的已审核请求，必要的公开帮助也须真实可见。原响应内尚未看见的失败不计为顺序纠偏；达到三次额度后的纠偏候选及安全硬停后的剩余提议记录为未执行，不伪造产品回执、不发下一目标请求。
- 原生工具列表成功返回数组、拒绝保留独立错误对象；原生装配对原会话结果值、原事件及调用 ID 严格对账。合法冷成员补投提醒只认实际产品发送、原父子身份、当前冻结派单及真实消息 ID，不以提示字面全局放行；主动续聊冷会话须先核已准入原父子、同任务、格内持久化头及原冻结收单。真实公开成员名称由同格在场宿主 namesOf 与已核父子会话绑定，list_agents 和 send_message 一致；未知错名只按普通工具错误拒绝，已证跨任务、越权、歧义或未准入的目标仍闭锁。错误原结果/消息来源仍拒绝。
- 新 live 响应证据合同 bound-v2：原供应 finishReason、原响应摘要、usage、逐消息摘要与实际 requestId 同批绑定。无工具停轮将其绑定真实 turn/end 及 N 宿主冷读或 T 终端冷读；只有供应 stop 与实际正常宿主结束满足前置时，才认可自然停轮。length 即使文字恰好完整，仍保留事实和用量而不发依赖该停轮的用户事件；宿主本地 completed 不等于供应自然 stop。已完成的工具动作独立判定，不伪造拒绝、不冒称截断是自然待答，也不自动重试。
- 独立 Owner 在当前包内直接填写语义凭证：实际公开消息、卡事实及选项、报告载荷或预标事件真实前置。裁判保存原消息/载荷 SHA-256、实际 cardDigest、reviewerRef、完整依据和 accepted，不向被测模型披露；未获实际完整呈卡确认不发送肯定答案。有自然语义时不系于已知脚本字面，拒绝 known-script 在 live 放行。

## 操作（可信 Owner）

以下仅为脱敏示例；用获准的真实宿主绝对路径代替占位。

```sh
node evals/tool-help-blind/run.mjs --mode live --live-profile current-profile-readonly \
  --live-output A --reviewer-ref owner-current-package --jobs 1 \
  --electron /APP/Contents/MacOS/Example --host-root /APP/Contents/Resources/host/node_modules/@deepseek-ai/dsh \
  --target '{"provider":"zhipu","model":"glm-5.3-flash","reasoningEffort":"high"}' \
  --case A02 --report batch-new.json
```

- output 仅允许 pilot、A、ME、R、X。入口核对各组的固定 ID 归属，后四批不重复计分 pilot 九格；各包只使用自己独占的组，重复报告文件拒绝。运行始终先验证环境、授权、冻结产品及格隔离。只以正式采集、脱敏和后验审计完整的 runStatus/grade 判结果；遇基础设施或安全硬停，保留前格证据及尚未启动的计划 ID，不换模、不自动重跑。
- 可信 Owner 于所选结果组的 reviews/ 读取逐条 question.json（实际消息及证据已检查私有值，合成格绝对根映射为 <CELL>）。按实际语义独立审阅后写同 reviewId 的 answer.json，必须提供 reviewId、reviewerRef、bindingSha256（question.binding 的 JSON.stringify 原字节 SHA）、accepted（布尔）及 rationale（完整判定理由）。只填当前已发真实问题，不提前答案、不要把其他主体或测试脚本当裁判。此处等待只等待本包 Owner 自己的运行期判断，轮内直接继续，不等待 Challenger/Expert/人工新审批；格墙钟仍生效。Challenger/Expert 事后通过问题、原摘要和裁决复核。
- 原始运行及失败均另取 runId，不覆盖旧样本。真实请求已发后的重跑须有当前授权；无请求的未启动格按批准范围续跑。若导出失败，保留独立实体格以免清理原始证据，仅导出分类及已用量，不泄漏未审原文。

## 专项验证

`node --test evals/tool-help-blind/live/live.test.mjs` 包含代理正反、缺审核拒绝、目标/授权门、流式原响应解析、真实 N/T 零网络接缝及冷读、严格导出正反、九格完整已知零网络响应轨迹。真实 N 必须明示 BLIND_DSH_ELECTRON 与 BLIND_DSH_ROOT；无这两项不能将条件跳过算通过。合成响应只证明基座接缝，不算真模型成绩。
