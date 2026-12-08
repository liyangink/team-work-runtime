# 五格真实校准对比摘要

本批已按批准顺序执行并对账。
唯一目标：zhipu/glm-5.3-flash（high，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。

| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Q01-A | verified | failed | 25 | 870327 | 17901 | 812928 | 14699 | 0 | 23 | 242.2 | BUSINESS_ENDPOINT_UNMET |
| Q01-B | verified | failed | 9 | 121601 | 9923 | 87744 | 7814 | 0 | 12 | 128.7 | BUSINESS_ENDPOINT_UNMET |
| Q03-B | verified | first_pass | 3 | 23511 | 2959 | 1280 | 2555 | 0 | 4 | 38.5 | 无 |
| Q03-A | verified | failed | 4 | 24863 | 1715 | 17536 | 1276 | 0 | 5 | 24.1 | BUSINESS_ENDPOINT_UNMET |
| V06-B | verified | first_pass | 5 | 53415 | 4177 | 34368 | 3518 | 0 | 5 | 53.5 | 无 |

未启动：无。
两端均有效成功且 usage 完整的配对：0/8；同一集合输入相对节省 不可算。仅是列出的同题观察，不将失败或未运行计为节省。

- Q01：A verified/failed，B verified/failed；输入 870327 / 121601，有效差值 不可算。
- Q03：A verified/failed，B verified/first_pass；输入 24863 / 23511，有效差值 不可算。

安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。
