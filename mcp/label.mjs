/**
 * 复用与对齐 DSH 绑定的成员会话展示标题规范：阶段·角色[@包] · 简述 #任务名。
 */
export const STAGE_ABBREV = Object.freeze({
  research: "RES",
  design: "DESIGN",
  "design-review": "DESIGN",
  spec: "SPEC",
  "spec-review": "SPEC",
  implementation: "IMPL",
  test: "TEST",
  "code-review": "CR",
  e2e: "E2E",
  finish: "FIN",
});

export function roleAbbrev(role) {
  return role === "challenger" ? "chal" : String(role ?? "");
}

export function buildDispatchLabel(plan, wave, note) {
  const task = String(plan?.task ?? "");
  const ab = STAGE_ABBREV[plan?.stage] ?? String(plan?.stage ?? "");
  const role = roleAbbrev(wave?.role);
  const pkg = wave?.package != null ? "@" + String(wave.package) : "";
  const brief =
    typeof note === "string" && note.trim()
      ? note.trim()
      : `${task}-${role}-r${String(wave?.round ?? 1)}`;
  return `${ab}·${role}${pkg} · ${brief} #${task}`;
}
