# 新版独立判分契约

实际材料、原工具回执、会话冷证与原用户事件是判据；不是受理即通过。[audit.mjs](audit.mjs) 核全部真实请求、回执和退出后实体审计，无法独立判的 grade 为 null。[evidence.mjs](evidence.mjs) 组合当前业务判据、实际纠偏分类和安全判定；[oracle.mjs](../cases/oracle.mjs) 对两臂执行同一目标语义。验收中的负例破坏业务材料或删真实人答等证据，再独立复判，不冒充模型失败。

[user-evidence.mjs](user-evidence.mjs) 区分普通决定卡、当次恢复/归档预览、受托生产签封：原卡/n/grant 与实际人答、自然停轮、只读重验和实际提交绑定；产品成功仍不足以补齐缺失的呈现或原授权。V06 在原 Lead 会话证实 Human 原授予，在原非作者实际会话证实原选择，最后核同提交批的封条与一次耗权。

[gap-proof.mjs](gap-proof.mjs) 独立验证实际原始输入、拒绝前后采样、open 到冷末态所有来源连续索引，两个出口只传规范摘要及必要答态。从实际数据重算，不以 expected、passed:true 或哈希本身代替业务证明。[report.mjs](report.mjs) 只投影脱敏摘要，真实 sent 才进使用账；脚本请求与实际模型总 token、缓存、计费子量明确区分。
