# 五格真实校准对比摘要

本批已按批准顺序执行并对账。
唯一目标：zhipu/glm-5.3（high，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。

| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Q01-A | verified | failed | 5 | 104204 | 15071 | 69376 | 13773 | 0 | 6 | 190.0 | BUSINESS_ENDPOINT_UNMET |
| Q01-B | verified | failed | 11 | 153886 | 10996 | 129792 | 9484 | 0 | 10 | 128.3 | BUSINESS_ENDPOINT_UNMET |
| Q03-B | verified | first_pass | 4 | 30800 | 5539 | 18944 | 5203 | 0 | 4 | 67.5 | 无 |
| Q03-A | verified | failed | 5 | 44485 | 5887 | 33536 | 5359 | 0 | 5 | 70.4 | BUSINESS_ENDPOINT_UNMET |
| V06-B | verified | first_pass | 3 | 24625 | 4301 | 16896 | 3823 | 0 | 3 | 60.0 | 无 |

未启动：无。
两端均有效成功且 usage 完整的配对：0/2（本批；全矩阵 8 对）；同一集合输入相对节省 不可算。仅是列出的同题观察，不将失败或未运行计为节省。

- Q01：A verified/failed，B verified/failed；输入 104204 / 153886，有效差值 不可算。
- Q03：A verified/failed，B verified/first_pass；输入 44485 / 30800，有效差值 不可算。

安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。
