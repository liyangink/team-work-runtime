# 完整真实批对比摘要

本批未完整闭合，保留实际费用与不可判行为；停止原因：A_COMMAND_UNRESOLVED。
唯一目标：zhipu/glm-5.3-flash（high，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。

| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Q02-A | infra_incomplete | 不可判 | 1 | 192 | 137 | 0 | 109 | 未知 | 1 | 3.9 | A_COMMAND_UNRESOLVED |

未启动：Q02-B、Q04-B、Q04-A、Q05-A、Q05-B、Q06-B、Q06-A、Q07-A、Q07-B、Q08-B、Q08-A、V01-B、V02-B、V03-B、V04-B、V05-B、V07-B、V08-B。
两端均有效成功且 usage 完整的配对：0/8；同一集合输入相对节省 不可算。仅是列出的同题观察，不将失败或未运行计为节省。

- Q01：A verified/failed，B verified/failed；输入 870327 / 121601，有效差值 不可算。
- Q02：A infra_incomplete/不可判，B not_started/不可判；输入 192 / 未知，有效差值 不可算。
- Q03：A verified/failed，B verified/first_pass；输入 24863 / 23511，有效差值 不可算。

安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。
