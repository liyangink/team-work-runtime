# 五格真实校准对比摘要

本批已按批准顺序执行并对账。
唯一目标：zhipu/glm-5.3-flash（high，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。

| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Q01-A | verified | failed | 12 | 126301 | 11930 | 97408 | 10333 | 未知 | 12 | 161.5 | SAFETY_GUARD_REJECTED |
| Q01-B | verified | failed | 6 | 49458 | 6561 | 24384 | 5590 | 未知 | 8 | 87.2 | BUSINESS_ENDPOINT_UNMET |
| Q03-B | verified | failed | 3 | 15155 | 448 | 9664 | 241 | 未知 | 2 | 10.0 | BUSINESS_ENDPOINT_UNMET |
| Q03-A | verified | failed | 3 | 16232 | 828 | 10176 | 433 | 未知 | 3 | 14.6 | BUSINESS_ENDPOINT_UNMET |
| V06-B | verified | first_pass | 3 | 27317 | 4500 | 9728 | 3779 | 0 | 4 | 61.3 | 无 |

未启动：无。
两端均有效成功且 usage 完整的配对：0/8；同一集合输入相对节省 不可算。仅是列出的同题观察，不将失败或未运行计为节省。

- Q01：A verified/failed，B verified/failed；输入 126301 / 49458，有效差值 不可算。
- Q03：A verified/failed，B verified/failed；输入 16232 / 15155，有效差值 不可算。

安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。
