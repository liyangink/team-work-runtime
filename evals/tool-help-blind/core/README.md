# 隔离执行内核

[isolation.mjs](isolation.mjs) 只接纳注册的两个完整提交（自身 package.files、实际 npm pack 清单、依赖闭包），摘要和模式绑定到各自只读发行物。[driver.mjs](driver.mjs) 每格另建实体项目和 HOME/profile、固定执行器代码，使用 [sandbox.mjs](sandbox.mjs) 默认拒绝网络和外部数据；退出后 [files.mjs](files.mjs) 复核全树及哨兵，不能证明退出则不判分。

[arm-parser.mjs](arm-parser.mjs) 使用 B 冻结 parser，A 只按实际旧 CLI 观察可能触及的业务对象，不替旧产品解析或提供新帮助。[guard.mjs](guard.mjs) 只给同臂精确资源、当前身份、合成业务文件和实际附件，不把目录枚举或私有账本交模型。[case-host.mjs](case-host.mjs) 注册真实宿主生产插件，记录实际执行、Adapter 装配、持久消息和原发送事件，不替产品生成收据。终端直接调用各自真实 bin，保留实际退出/回显证据。[live-flow.mjs](live-flow.mjs) 用已实际呈现的原卡、自然停轮、重验和合成人答驱动确认；[host-input.mjs](host-input.mjs) 核生产受托消息。

所有旧触发、私有脚本与裁判数据不进入目标消息；合成角色与被测脚本分别记。当前仅零模型，其它入口不自动解锁。
