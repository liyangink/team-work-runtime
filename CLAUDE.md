# Claude Code 仓库入口

在规划、实现、审查或迁移本仓库前，完整读取并遵守 [`AGENTS.md`](AGENTS.md)。涉及平台无关 Runtime 改造时，同时读取 [`docs/runtime-roadmap.md`](docs/runtime-roadmap.md)。

不要在本文件复制开发规则；`AGENTS.md` 是唯一事实源。

<!-- codemap:enhance:start -->
## Codemap Knowledge Summary

### Architecture

- [跨模块禁忌] `dsh` 不得实现波次推进、门禁判定或状态推导，只能调用 `runtime-v3` 命令层 → 否则插件与终端两条通道会给出不同的业务结论
- [跨模块禁忌] 任何实现模块不得 import `tests/`；`tests/` 也不得被发布白名单收编 → 否则发布制品会带上测试依赖
- [数据流方向] 任务事实只能经 `cli.mjs` 在任务锁内单次原子提交写入 journal，视图（`artifacts.json`/`packages.json`/报告投影）一律可重建 → 手写视图会让"目录即状态"失效
- [数据流方向] 摘要只能走 `policy` 的 `digestValue` 或 `digestBytes`，两条口径不得互换 → 互换后全部历史任务的指纹与人工批准同时失效
- [数据流方向] 政策数据单向读取：`runtime-v3` 读 `workflow` / `team-work`，数据层不得反向依赖代码
- [一致性红线] `workflow` 的 `teamScene` 必须与 `team-work/policies/default.json` 的 `scenes` 键同名 → 否则 `SCENE_UNKNOWN` 直接失败，或规则文件被当成"全场景公共规则"静默注入
- [一致性红线] 同一 `(stage, outcome)` 只能有一条边；门只有 `requirement === "required"` 被消费 → 多一条即 `WORKFLOW_EDGE_INVALID`，非 required 等于取消该门
- [发布红线] 发布边界只能显式收编（`package.json.files` 无整目录兜底），新增运行时代码未登记则在本地全绿而安装后消失
- [契约红线] 卡片字段经 `shell/public-view.mjs` 白名单投影，"卡片形状"本身是对外契约；新增字段必须显式登记
- [权限红线] 非作者评审每轮强制在场，核心场景另需非作者 Expert 技术裁决；人工门批准必须绑定当前制品指纹，制品变化后旧批准失�
## How to Use These Knowledge Docs

Above is a compact summary. **Before editing, call `search_knowledge(query)` for full business rules/constraints, and `get_dependencies`/`get_call_chain` for callers.** Prefer codemap tools over grep/bash/Read for locating code.
<!-- codemap:enhance:end -->
