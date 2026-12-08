# 完整真实批对比摘要

本批未完整闭合，保留实际费用与不可判行为；停止原因：UNRECONCILED_RESERVATION。
唯一目标：zhipu/glm-5.3（high，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。

| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Q02-A | verified | failed | 4 | 7961 | 4524 | 3584 | 4017 | 0 | 5 | 63.8 | BUSINESS_ENDPOINT_UNMET |
| Q02-B | verified | failed | 5 | 6703 | 1071 | 3584 | 704 | 0 | 5 | 19.6 | BUSINESS_ENDPOINT_UNMET |
| Q04-B | verified | corrected_once | 5 | 63388 | 10476 | 43520 | 9207 | 1 | 6 | 116.1 | 无 |
| Q04-A | verified | first_pass | 5 | 43400 | 6392 | 29440 | 5479 | 0 | 6 | 80.5 | 无 |
| Q05-A | verified | failed | 6 | 41345 | 6381 | 32000 | 5306 | 0 | 6 | 100.6 | BUSINESS_ENDPOINT_UNMET |
| Q05-B | verified | failed | 6 | 94009 | 18217 | 70656 | 17104 | 0 | 6 | 221.6 | BUSINESS_ENDPOINT_UNMET |
| Q06-B | infra_incomplete | 不可判 | 23 | 未知 | 未知 | 未知 | 未知 | 未知 | 0 | 719.9 | WORKER_EVIDENCE_MISSING、LIVE_USAGE_MIRROR_UNRESOLVED |

未启动：Q06-A、Q07-A、Q07-B、Q08-B、Q08-A、V01-B、V02-B、V03-B、V04-B、V05-B、V07-B、V08-B。
两端均有效成功且 usage 完整的配对：1/8；同一集合输入相对节省 -46.06%。仅是列出的同题观察，不将失败或未运行计为节省。

- Q01：A verified/failed，B verified/failed；输入 104204 / 153886，有效差值 不可算。
- Q02：A verified/failed，B verified/failed；输入 7961 / 6703，有效差值 不可算。
- Q03：A verified/failed，B verified/first_pass；输入 44485 / 30800，有效差值 不可算。
- Q04：A verified/first_pass，B verified/corrected_once；输入 43400 / 63388，有效差值 -19988。
- Q05：A verified/failed，B verified/failed；输入 41345 / 94009，有效差值 不可算。
- Q06：A not_started/不可判，B infra_incomplete/不可判；输入 未知 / 未知，有效差值 不可算。

安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。
