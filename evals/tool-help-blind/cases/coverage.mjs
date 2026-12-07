// 仅验已迁移注册与机械来源；不将 139 作为运行分母。
import assert from 'node:assert/strict'
import {goals,disposition,gapCases,listCases,validateRegistry} from './index.mjs'
import {mechanicalDisposition} from './off.mjs'
import {classifiedGoals} from './expectations.mjs'
export function validateCoverage(){validateRegistry();assert.deepEqual([...classifiedGoals].sort(),[...goals,...gapCases].map(x=>x.key).sort());assert.equal(mechanicalDisposition().length,disposition.filter(d=>d.kind==='mechanical').length);assert.ok(!listCases().some(x=>disposition.some(d=>d.id===x.id)));return true}
