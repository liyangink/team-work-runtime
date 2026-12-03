---
name: clarity-review
description: 从需求、方案或代码变更审阅带证据的关键方向选择与核心阻碍，先分流再请人判断，按当前快照恢复；直接用公共规范，无需 clarity-writing。TWR 已自动带入同源规则时不重复调用，用户明确调用仍处理。不用于普通摘要或代替技术测试。
metadata:
  version: 0.3.0
---

# 明晰审阅

读取 [公共规范](../clarity-guidance/output-standard.md) 与 [审阅规则](references/review-rules.md)，不再调用写作入口重复处理。

先识别上下文：有明确 TWR 任务、阶段与范围时按审阅规则的 TWR 边界，沿用现有报告/方案/决定事实；已知 TWR 但事实缺失时标未知，不转成独立账本。独立审阅需持久记录、反馈或恢复时再读 [独立记录](references/standalone-records.md)；需要具体案例时读 [示例](references/examples.md)。

TWR 在方案批准、最终验收与实质技术取舍卡自动带入 review-rules.md 的同源审阅短节选（新式确认卡走专用确认段，普通状态与机械卡不注入），不再每卡自动提取完整必读两段；需要完整必读时可运行 `tw help clarity review` 或直接读取所引用文件，不强制重复调用本技能，用户明确调用时照常处理。不得因能修就修、扩范围、联系人或部署；正式等待期间不调查、派发或推进。

独立安装须携带同级 clarity-guidance，核对宿主实际正文/基址；缺资源诊断，不增门禁。原记录优先，不改个人旧技能、不转接旧名调用。
