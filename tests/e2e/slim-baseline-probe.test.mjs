import test from "node:test"
import assert from "node:assert/strict"
import { freezeOld, hookProbe, staticBytes, single, dual, SLIM_BASELINE, assertBaseline } from "../support/slim-baseline-probe.mjs"

  test("P0 真实正式投递前规则合并、Lead 时点上下文与原父级唤醒附带事实", { timeout: 120_000 }, async t => {
    if (!process.env.DSH_TEST_HOST) { t.skip("未指定独立 DSH_TEST_HOST"); return }
    const frozen = await freezeOld(t)
    const measured = await hookProbe(t, frozen.root)
    for (const key of ["memberMergedBytes", "generalBytes", "dispatchRuleBytes", "attachedReadyEvidenceBytes", "noticeAddedBytes", "localRequests", "externalRequests"]) assert.equal(measured[key], SLIM_BASELINE.hook[key])
    for (const key of ["format2-history", "history-only"]) assert.deepEqual(measured.history[key], SLIM_BASELINE.hook.history[key])
    await frozen.verify()
  })
  test("P0 静态 help/schema/规则字节与冻结发布来源", async t => {
    const frozen = await freezeOld(t)
    const measured = await staticBytes(frozen.root)
    assert.deepEqual(measured, SLIM_BASELINE.static)
    t.diagnostic(JSON.stringify({ product: frozen.product, dependencies: frozen.dependencies, static: measured }))
    await frozen.verify()
  })
  for (const long of [false, true]) test("P0 真实宿主 warm 单包首派：" + (long ? "长背景" : "短背景"), { timeout: 120_000 }, async t => {
    if (!process.env.DSH_TEST_HOST) { t.skip("未指定独立 DSH_TEST_HOST"); return }
    const frozen = await freezeOld(t)
    const result = await single(t, frozen.root, { long }), scenario = long ? "warm-long" : "warm-short"
    assertBaseline(scenario, result)
    t.diagnostic(JSON.stringify({ scenario, ...result }))
    await frozen.verify()
  })
  for (const cold of [false, true]) test("P0 真实双包独审与仅甲返工：" + (cold ? "冷父级 status 取数" : "原唤醒直接推进"), { timeout: 120_000 }, async t => {
    if (!process.env.DSH_TEST_HOST) { t.skip("未指定独立 DSH_TEST_HOST"); return }
    const frozen = await freezeOld(t)
    const result = await dual(t, frozen.root, { cold }), scenario = cold ? "dual-cold" : "dual-direct"
    assertBaseline(scenario, result)
    t.diagnostic(JSON.stringify({ scenario, ...result }))
    await frozen.verify()
  })
