# 工具校验修复、逐层帮助重设计与盲测验收规划

状态：**已规划、待开单执行**（本文档用于固化前置实机排查结论、后续五阶段任务拆分与交接检查点，不代表以下修复或测试基座已经实施）。

## 一、接手上下文与当前基线

1. **已验收实施任务（`prompt-opt-impl-v3`，暂未归档）**：按 [`prompt-injection-optimization-plan.md`](prompt-injection-optimization-plan.md)（SHA-256 `df11fb29999be006f7c2776093af9bad158d833c7a2a881c04de855cf738978f`）完成实施阶段验收（76 个发布文件聚合 SHA-256 `8cda4c56e828af18243b9b9f83077effa24534ce7aca85c9343090f6845e69e5`，工作树同时完整保留死门修复）。
2. **暂挂实机对照任务（`prompt-opt-headless-e2e`，暂不追加第 4 轮）**：已在隔离环境完成 8/8 宿主插件 E2E、离线 31/31、仓库契约 16/16 及 23 格真实模型对比（详见 [脱敏对照报告](../evals/prompt-opt-headless-e2e/results/report.md) 与 [汇总数据](../evals/prompt-opt-headless-e2e/results/summary.json)）。当前停在自主第 3 轮上限（唯一遗留为评测脚本 [`truth.mjs`](../evals/prompt-opt-headless-e2e/code/truth.mjs#L31-L32) 的离线否定句拦截反例），先暂挂，待后续治理完成或另行决定归档，**严禁改写历史实机证据或旧任务账本**。
3. **本规划不改变的边界**：工作树既有死门修复、已批准历史方案原文及独立 `skills/clarity/` 均原封保留。

## 二、前置实机排查与源码审计核心发现

实机对比证实：静态减重有效（Skill 正文 `34,583 → 19,936 B`、确认呈现 `6,764 → 5,087 B`），但全量成本与行为表现有增有减（如 S2 耗时与输入翻倍、S1 查完 `plan --help` 仍传错 `model`、S3 Lead/Challenger 增而 Expert 减）。经四路源码与原生 Trace 只读排查，确认 20 项问题（按严重度与修复优先级）：

### P0（严重：意外写盘、历史销毁、静默丢产物或无法恢复）

1. **`restore --list` 非纯只读且混列坏快照**（[`cli.mjs:3513-3586, 6281-6305`](../runtime-v3/cli.mjs#L3513-L3586)、[`store.mjs:345-360`](../runtime-v3/store.mjs#L345-L360)）：分支前调用 `loadTask(...repair:true)`，派生索引失配时直接写回；坏快照也会列入 `versions[]`。
2. **`archive` 未预先披露递归删除活动历史**（[`cli.mjs:4393-4450, 6423-6437`](../runtime-v3/cli.mjs#L4393-L4450)）：归档后只留有效产物与精简记录，删除活动任务 `reports/` 与 `snapshots/`（不可再 `restore`），未完成任务直接写 `partial`。
3. **参数校验白名单遗漏 11 个命令**（[`cli.mjs:78-109, 6846`](../runtime-v3/cli.mjs#L78-L109)）：`checkFlags` 仅覆盖 10/21 命令；如 `init` 直接判定 `argv.includes("--force")`，传入 `--force false` 仍强制覆盖。
4. **`deliver` 多路径静默丢弃且无法安全交付带逗号文件名**（[`cli.mjs:23-26, 102-105, 6135-6139`](../runtime-v3/cli.mjs#L23-L26)）：单 `--paths` 后空格多路径仅收首个，每个 token 无条件 `split(",")`，漏列将移出有效清单。
5. **`ROLES_CORRUPT` 修复指引引向必拒接口**（[`cli.mjs:197-203, 711-731, 4870-4909`](../runtime-v3/cli.mjs#L197-L203)）：报错 `fix` 诱导运行 `roles --resolve`，实际 `updateAgents` 遇坏映射拒报 `AGENTS_STATE_CORRUPT`；混用 `--set` 与 `--resolve` 会覆盖全三角色。
6. **`gap.id` 可重复碰撞**（[`cli.mjs:2079-2087, 4136-4157`](../runtime-v3/cli.mjs#L2079-L2087)）：`open`/`--add-gap` 不判重，`--answer-gap` 用 `find` 只改首条；单传 `--answer` 静默忽略。

### P1（高优先级：实机已触发报错、上下文膨胀或跨端不等价）

7. **`tw help tw-dispatch` 默认返回 28.9 KB 编排原文**（[`cli.mjs:6489-6562`](../runtime-v3/cli.mjs#L6489-L6562)）：S2 开局拉取 49.2 KB 细分帮助（含 33.8 KB `tw-dispatch` 帮助）并伴随 230.2 KB `reasoning` 被宿主逐轮重放，导致 S2 输入 3.9 万→9.2 万、耗时 200 秒→670 秒；S3 Lead 上涨同源。
8. **`plan --help` 缺显式 `ModelRef` 示例且三处模型写法分裂**（[`cli.mjs:1098-1121, 4528, 5942-5985`](../runtime-v3/cli.mjs#L5942-L5985)、[`dsh-map.mjs:48-75`](../runtime-v3/dsh-map.mjs#L48-L75)）：`plan --help` 只写 `model?`、全文 0 次出现 `modelName`；同一命令内 `--user-direction.fields` 收字符串而 `--packages[].model` 强制对象，导致 S1 Lead 查帮助后首次填模型仍被 `PLAN_REJECTED` 拒绝。
9. **原生 `tw-dispatch` 与终端 CLI 权限能力不等价**（[`tw-dispatch.js:70-77, 207-255`](../dsh/tw-dispatch.js#L70-L77)、[`cli.mjs:5064-5174`](../runtime-v3/cli.mjs#L5064-L5174)）：原生 `writables` 无等价 `--writable none`（空数组表示沿用已有授权）；`userDirection` 准备期仅认领单 Owner 对应可写字段；输出 schema 含从未生成的 `complete`/`needs-user-report`。
10. **错误回执缺精确修复且回显整段超长原文**（[`cli.mjs:41-47, 215-219, 4529-4535`](../runtime-v3/cli.mjs#L41-L47)）：`PLAN_REJECTED` 等不给合法字段模板；S5 无效 `--user-direction` 回显近 3 KB 原文却不指出错位字段；成员帮助缺成功凭证字段说明。
11. **常驻系统段裁决限定缺失与角色引导差异**（[`settings.js:53-64`](../dsh/settings.js#L53-L64)）：系统段“技术裁决仅按用户明确授权”缺少“修改设置”限定，易误导为策略默认要求亦需再问；S3 Challenger 保底重读全量新版 Skill（20.4 KB）抵消收益，而 Expert 仅查 `review --help`（4.9 KB）省下 55% 输入。

### P2 / P3（中低风险与实机未覆盖盲区）

- **P2（12–17）**：`decide` 帮助漏单张 `round-limit` 必传 ID 与 6 个 `amend` 字段；`review` 总览与细分对 `scope` 表述冲突且缺 Expert 15 格双结论矩阵；`plan` 帮助未按登记/恢复分列必填条件且路径重叠报错把不可并行写反成“才可写”；`migrate` 漏写快照和 `ok:true` 停滞态 `halted`，`refresh-artifacts` 漏单包禁 `--package` 与评审在途拒签；`route --basis` 接受纯空白且静默覆盖旧路由，`release-writer --revoke` 漏 `reason` 报错反指补互斥 `quote`；实机对 8 个低频命令（`refresh-artifacts`/`restore`/`retire`/`release-writer`/`migrate`/`archive`/`init`/`dispatch-abort`）、多卡并存消歧及多包 `must-fix` 返工均为 0 次模型调用覆盖。
- **P3（18–20）**：未知命令导航漏 4 个命令、任务名漏“首字符非连字符”、`packages.json` 根键文档偏差（实为 `items`）；`tw-dispatch` `note` 词数限制未校验；挂起评测任务中 `truth.mjs` 否定句拦截漏洞。

---

## 三、五阶段独立任务治理规划

### 设计原则
1. **彻底重写而非从旧文剪贴**：旧提示词与参考文档只作背景素材与事实验证对照；全部 L0–L4 提示词按接口契约与代码事实**从头重新设计**，并逐条经四问检验（信息是否足够、是否准确、有无歧义、能否更短）；源码与旧文档冲突单列记录。
2. **先解单文件耦合，再高并发推进**：因当前 21 命令及帮助均集中于 [`cli.mjs`](../runtime-v3/cli.mjs)，实施阶段波次 1 先修 BUG 并拆出独立 `runtime-v3/help/` 域模块，使波次 2 能 4 包互斥并行。
3. **盲测底座独立设计、离线验绿再跑真模型**：现有评测基座写死命令白名单、缺少盲测读封锁与复杂状态夹具，必须先设计再实现并用零模型自检全绿，最后才开真模型盲测跑批。

### 任务编排表

| 任务序号与入口 | 目标与范围 | 内部高效分包（可写范围互斥） | 门禁与验收要点 |
|---|---|---|---|
| **任务 1**<br>`--entry design`<br>（启用 Expert） | 盘点 21 命令 + 原生工具全部有用参数、确定 P0–P2 运行时 BUG 修法、从头设计 L0–L4 逐层帮助树、列出源码/旧文档全部冲突 | **并行 2 包 + 1 汇总**：<br>1. `cli-bug-audit`：全量有效参数表、P0–P2 代码修复规格、冲突清单<br>2. `help-tree-design`：L0–L4 逐层信息结构（工具/参数/示例/报错 `fix`）与四问校验<br>3. `design-merge`（依赖 1、2）：合稿产出完整设计方案与模块拆缝计划 | Challenger + Expert 终审后停在 **`design-approval` 人工门**，由用户批准方案 |
| **任务 2**<br>`--entry implementation`<br>（启用 Expert） | 先修全部运行时代码 BUG 并拆分帮助模块，再四路并行重写帮助树、报错 `fix`、DSH 工具与主 Skill，加一致性门禁测试 | **3 波次递进**：<br>· **波次 1**（单包 `runtime-bugfix-and-split`）：修 P0/P1 代码 BUG + 从 `cli.mjs` 拆出 `runtime-v3/help/` 域模块<br>· **波次 2**（**4 包并行**）：`help-lifecycle`（8 命令）/ `help-member-review`（2 命令）/ `help-recovery-ops`（10 命令）/ `dsh-and-skill-sync`（DSH 与主 Skill）<br>· **波次 3**（汇总 `impl-verify`）：加 parser/help/example 机械一致性门禁 + `npm test` | Challenger + Expert 终审后由用户进行 **实施人工验收** |
| **任务 3**<br>`--entry design`<br>（启用 Expert） | 设计纯盲测隔离基座与全分支测试用例矩阵（涵盖 21 命令全分支、8 个 0 覆盖低频命令、错参纠偏与坏状态恢复） | **并行 2 包 + 1 汇总**：<br>1. `harness-arch-design`：盲测读封锁守卫（拦截源码/references/docs/.team-work）、Lead 与成员双端驱动、三态行为判分器<br>2. `case-matrix-design`：全部正反分支与前置状态构造器设计<br>3. `test-design-merge`：合稿并预估实机预算 | Challenger + Expert 终审后停在 **`design-approval` 人工门**，确认盲测矩阵与预算 |
| **任务 4**<br>`--entry implementation`<br>（启用 Expert） | 按任务 3 方案实现盲测底座、前置夹具生成器与判分器，并**只用零模型/模拟响应离线跑通全部分支夹具** | **并行 3 包 + 1 汇总**：<br>1. `harness-core`：隔离沙箱守卫与双端驱动<br>2. `fixtures-and-cases`：坏索引、冲突迁移、旧写者、多卡、逗号路径、15 格矩阵等前置生成器<br>3. `scorer-and-audit`：三态判分器（一次通过 / 报错后一次纠正 / 失败）<br>4. `harness-verify`：全夹具零模型离线回归验收 | Challenger + Expert 终审后由用户验收基座（本任务零外部模型请求） |
| **任务 5**<br>`--entry test`<br>（启用 Expert） | 在任务 4 基座上执行真模型纯盲测闯关（只读精简主 Skill + 现场 `tw help` + 报错纠错）；依据实测结果决策原参考文档去留 | **并行 4 组跑批 + 1 汇总**：<br>· 4 组并行：主流程全分支 / 成员与评审 15 格 / 8 个低频恢复命令 / 错参纠偏与坏状态恢复<br>· 汇总包：输出逐 case 三态通过表 + **原参考文档处置建议**（归档 `docs/` 或保留最小版） | Challenger + Expert 终审后由用户 **最终验收**，并顺带处置挂起的 `prompt-opt-headless-e2e` |

## 四、接手与启动建议

1. 接手会话应先读取 [`AGENTS.md`](../AGENTS.md)、[`docs/runtime-roadmap.md`](runtime-roadmap.md) 及本文档；不改动历史任务账本或已批准方案原文。
2. 启动任务 1 前仅需与用户确认：① 任务 1 自身 Owner/Challenger/Expert 选用模型（如均设为高推理模型）；② 任务 1 入口 `design` 及单包/多包可写范围（仅撰写方案文档，不提前改产品源码）。
