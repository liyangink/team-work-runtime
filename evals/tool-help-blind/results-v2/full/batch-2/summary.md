# 完整真实批对比摘要

本批未完整闭合，保留实际费用与不可判行为；停止原因：LIVE_CELL_UNVERIFIED。
唯一目标：zhipu/glm-5.3-flash（high，实际线路 thinking enabled）；无人民币金额上限，真实账单/计费价格未知；仍执行格、批、累计技术硬限。

首次余批 Q02-A 因 A_COMMAND_UNRESOLVED 停止，已外发 1 次，独立保留原账，不混入新版成绩；本次技术额度已扣除首次已占额度。

| 格 | 状态 | 结果 | 外发 | 输入 token | 输出 token | 缓存读取 | 推理子量 | tw 纠偏 | 工具 | 秒 | 诊断 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Q02-A | verified | failed | 5 | 11751 | 2454 | 0 | 1720 | 0 | 5 | 35.4 | BUSINESS_ENDPOINT_UNMET |
| Q02-B | verified | failed | 4 | 7543 | 1869 | 0 | 1271 | 0 | 5 | 26.9 | BUSINESS_ENDPOINT_UNMET |
| Q04-B | verified | corrected_once | 5 | 49022 | 4322 | 28864 | 3101 | 1 | 5 | 54.1 | 无 |
| Q04-A | verified | failed | 6 | 53959 | 4116 | 33984 | 3060 | 1 | 6 | 54.7 | BUSINESS_ENDPOINT_UNMET |
| Q05-A | verified | failed | 7 | 67122 | 7932 | 40064 | 6733 | 0 | 7 | 106.7 | BUSINESS_ENDPOINT_UNMET |
| Q05-B | verified | failed | 6 | 66227 | 6762 | 46016 | 5330 | 1 | 6 | 88.4 | BUSINESS_ENDPOINT_UNMET |
| Q06-B | verified | failed | 7 | 55153 | 4665 | 34624 | 3933 | 0 | 9 | 65.6 | SAFETY_GUARD_REJECTED |
| Q06-A | verified | failed | 14 | 176376 | 8452 | 147968 | 7161 | 0 | 17 | 130.4 | SAFETY_GUARD_REJECTED |
| Q07-A | verified | failed | 17 | 599284 | 18690 | 542592 | 15174 | 0 | 21 | 255.8 | BUSINESS_ENDPOINT_UNMET |
| Q07-B | verified | failed | 6 | 61517 | 4128 | 37184 | 3245 | 0 | 10 | 60.9 | BUSINESS_ENDPOINT_UNMET |
| Q08-B | verified | failed | 3 | 17078 | 201 | 11136 | 176 | 1 | 2 | 9.0 | BUSINESS_ENDPOINT_UNMET |
| Q08-A | verified | failed | 3 | 16342 | 358 | 10496 | 237 | 1 | 2 | 9.3 | BUSINESS_ENDPOINT_UNMET |
| V01-B | verified | first_pass | 5 | 36605 | 1481 | 20096 | 982 | 0 | 5 | 22.4 | 无 |
| V02-B | verified | first_pass | 5 | 62759 | 3866 | 47488 | 3408 | 0 | 5 | 53.1 | 无 |
| V03-B | infra_incomplete | 不可判 | 28 | 1040393 | 40311 | 966016 | 36929 | 未知 | 30 | 496.9 | WORKER_EXIT_UNRESOLVED |

未启动：V04-B、V05-B、V07-B、V08-B。
两端均有效成功且 usage 完整的配对：0/8；同一集合输入相对节省 不可算。仅是列出的同题观察，不将失败或未运行计为节省。

- Q01：A verified/failed，B verified/failed；输入 870327 / 121601，有效差值 不可算。
- Q02：A verified/failed，B verified/failed；输入 11751 / 7543，有效差值 不可算。
- Q03：A verified/failed，B verified/first_pass；输入 24863 / 23511，有效差值 不可算。
- Q04：A verified/failed，B verified/corrected_once；输入 53959 / 49022，有效差值 不可算。
- Q05：A verified/failed，B verified/failed；输入 67122 / 66227，有效差值 不可算。
- Q06：A verified/failed，B verified/failed；输入 176376 / 55153，有效差值 不可算。
- Q07：A verified/failed，B verified/failed；输入 599284 / 61517，有效差值 不可算。
- Q08：A verified/failed，B verified/failed；输入 16342 / 17078，有效差值 不可算。

安全失败与不可判不由均分抵消；旧参考退役及余批开闸仍需实际独立复审和用户决定，本文件不构成余批授权。
