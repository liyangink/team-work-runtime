# 首次真实校准的受阻定位（无二次外发）

结论：真实 Q01-A 首轮已送达、用量完整；下一请求因宿主输入来源审核不能闭合，在发送前被拦截。不可据此判断模型能力，必须保留此次账、本包暂不完成，等待新用户授权后才能另次校准。

- 当次运行前的最后一份 [Z1–Z7 证据](offline-5ea2561c-8d08-437b-b1c7-f1fed403e1e6.json) SHA-256 `64c636e7a4497e46cff004ae478cb3170a8f91f7cf92538ce2067de95d932db0`：七门通过、externalRequests=0，正式产品套件 878/878 通过、0 失败/跳过，实包 103/103；评测专项 26/26（含真实隔离宿主零连接自动多轮、B 同轮子通知、安全技术限额）。较早一份 Z 机器证据也保留，后者才是实际开闸绑定的快照。
- [首格机器证据](Q01-A-64eec21d-4958-4147-bda7-16ac3abe5718.json) SHA-256 `77e5c358e9b873e1e082971e55efcbafff7b2c83325ce72ba1199848b6140dfc`：Q01-A 外发 1，3933 输入 token、778 输出 token（其中推理子量 755、缓存读 0，cache write 未报），真实金额未知。实际单目标连接授权和接受各 1，拒绝及连接错误 0；整格退出后全文件审计 ok。目标工具调用 2，只有真实 tw help 的回执闭合；下一次原装配 HOST_INPUT_UNRESOLVED，不曾外发。具体未闭合的第二个工具名未在其脱敏报告中单独保留，因此不能根据此次报告反推具体模型动作或安全失败。首过/纠偏均不可判。
- [实际预约账](reservations-v2.json) SHA-256 `246f2e75278600eb7cb43900e38a9d79bc301b39a7c2fb043ad5d6dd6f9fc0fa`，已送达请求为 settled，批 hardStop=HOST_INPUT_UNRESOLVED；未解除、未重置，Q01-B、Q03-B、Q03-A、V06-B 和余批 19 格全部未启动。摘要见 [summary.md](summary.md)。

## 零连接根因复现（不代替真实成绩）

以同一 A 冻结包和真实隔离 DSH 0.2.2-rc.5，使用本地合成响应驱动同一实际宿主的两工具回合；外部请求均为 0。

| 合成首响应的两个工具 | 观察结果 |
|---|---|
| 合法 tw help + 合法 skill | 两个真实工具回执均存在，第二次装配通过、自然停轮。 |
| 合法 tw help + 未准入 skill | 调用有记录而第二工具无回执投影；下一装配同样报 HOST_INPUT_UNRESOLVED。 |
| 合法 tw help + 读取尚不存在的合成业务 report.md | 调用有记录而第二工具无回执投影；下一装配同样报 HOST_INPUT_UNRESOLVED，细分 HOST_RAW_TOOL_RESULT_UNVERIFIED 与 FINAL_INPUT_UNOBSERVED。 |

额外用缺文件的单工具复现：守卫实际记录 GUARD_FILE_ENTITY / ordinary-tool；冷读原宿主 tool/result，回显为 `Error: Cannot read properties of undefined (reading 'at')`。在 [case-host.mjs](../../core/case-host.mjs) 的原生 execute 外壳，guard 拒绝被造为普通 `{ok:false,code,errorClass}` 后仍交原工具的成功输出 renderer；该 renderer 对缺少成功字段的形态抛错，导致实际 DSH 错误原回执未进入 hostResults，下一装配无法取得同一原回执的来源许可。合法双工具正例排除了“一次响应含两工具必失败”的推断。上述代码缺陷及复现已确定；它能够解释实际同形中断，但当次真实第二工具的具体拒绝类别和原因尚未直接获证。

建议下一次获明确授权后，只修评测器 guard 拒绝/原生宿主错误回放的实际来源绑定，不修改产品或判据、不放宽守卫；补合法双工具与实际拒绝负例，导出发送前来源拒绝码及无结果调用引用，按修后快照重新经过全部 Z 门。再用新审批与独占的新校准批账、新 runId 执行获准格，历史首次请求始终保留，不把本次不可判或无外发探针混入有效成功成本。现已停发，未进行第二次实际请求。
