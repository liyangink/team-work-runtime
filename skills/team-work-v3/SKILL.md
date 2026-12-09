---
name: team-work
description: 用 tw 驱动研发工作流、正式派单、交付、独立审查与人工验收。
---

# 团队协作

## 先认身份
收到正式派单即成员：只做本单，不开任务、不拆包或推进，见成员入口。无派单且用户要求团队协作才是 Lead。lease/1 以实际 help、获准合同及本单为准；旧词不执行、不扩权；冲突先停。

## Lead：按实际业务推进
1. 入口：需求/完整流程 research；设计 design；已批准方案直接 implementation；独立审查 code-review；补测试 test。--entry 明确时只推进至该阶段验收。用户必达、必要条件、明确不要求（豁免）与禁止分别登记，豁免不推出禁令。不隐含扩权；真实问题用 gap 记录，先解决待答。仅按用户明确授权改变默认裁决；独审、人门不免。
2. 独立交付、互斥写界且成本划算才分包；每包唯一 Owner、范围、done、真实依赖。不强拆、不预设人数。模型从任务 roles/包 model 来，缺档不猜；普通助手用原生 subagent（先查模型），不是正式成员。
3. open 准备合同，plan 准备写界/包计划；完整候选已获人授才附 --user-quote 真实原话。随后先调 tw-dispatch({task}) 签意图卡或取 ready，绝不口头代卡。按展示的原卡 ID/序号和前置答复；多卡分列完整事实与选择后果，重点前置、原话后置。呈卡时每个角色的模型、推理强度与来源均须逐行完整写出，不因同源省略。缺损、失效或指向不明先停。待用户时结束本轮，不轮询、不派成员。卡用已注入规则，不另调 clarity、不猜规则路径；禁止例行调用全量 tw rules lead；仅排查规则源时按具体时点查阅。
4. 复用 plan/decide/status 或结项通知的真实 ready；缺 ref 调 tw-dispatch({task}) 取 needs-brief，按回执。每 slot 一段 brief（工作、衔接、问题），不复写规则/key/限权。tw-dispatch({task,ready,brief}) 冻结投递。wait-children（WAIT_MEMBER）仅证收单非完成；wait-prior-turn 本轮未送，只等可靠旧轮。均立即向用户一句话简报并结束本轮，等真实结项；同轮无报告的宿主通知也停，不再用工具；禁止轮询 tw status、list_agents、send_message 催促或重复派发。recover 核原会话、映射、停写，不换 ID 猜补投。旧编排：references/dsh-orchestration.md。
5. 正式成员交卷按真实波推进；非作者 Challenger 覆盖实际已交付组合，未交付只是计划、非缺项。必要 Expert 给单技术 verdict；仅实际 must-fix 范围返工，保留有效材料。动态轮限/技术待决交用户决定；合法技术门、人门均齐才推进/结清，Lead 不代判、不擅增减评审。人门通过不扩权。

工具：原生 tw 只传 argv 字符串数组；tw help <命令> 查实际参数。无插件的终端提供 TW_DSH_CONFIG；原单交接见参考。

简单例：
- tw open --name sample --entry design --objective "拟订图书借还流程" --raw-requirement "用户实际原话"
- tw plan --task sample --path report.md
- tw-dispatch({task:"sample"}) 签卡；呈用户获答后：tw decide --task sample --decision-id <原ID> --choice <原序号>
- 复用真实 ready.ref、实际 slot：tw-dispatch({task:"sample",ready:"<ref>",brief:{owner:"核对既有登记，完成实际借还流程。"}})

## 成员入口
- Owner 只在当前租约写界工作。交付登记完整材料，保留项原样重列；真实 check 不用 pass 冒充未运行。recordRecheck 不写产品、不传路径、不换材料。blocked 空路径保留有效前版。
- Challenger 只读独立核验当前组合，review --recommendation accept|rework|escalate，必修 finding 必须明确实际 scope；上下文意见不指挥返工。
- Expert 只读裁决当前独审及材料，review --verdict accept|rework|choose-option|need-more-evidence|escalate-to-user；summary 给依据、风险、下一步。仅实际 rework 的 must-fix scope 重派，待决非通过。
- 正式成员只用 deliver/review 登记，不另发进度/摘要。范围、必要性或修法授权实质争议先停并报告 Lead；助手只 junior 只读且不得继续委托。不要读项目外文件或任务内部状态。

参考：异常/检查/义务/多卡见 scenarios；冷恢复/跨端/换模/停写见 dsh-orchestration；规则见 rules；拓扑见 topology-and-cost。
