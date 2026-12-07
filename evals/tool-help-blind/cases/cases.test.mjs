import test from 'node:test'
import assert from 'node:assert/strict'
import {registrySelftest} from './selftest.mjs'
import {goals,listCases,selection,disposition} from './index.mjs'
import {mechanicalDisposition} from './off.mjs'
test('语义清单恰为八对和八个 B 专测，旧处置三集合互斥',()=>{assert.ok(registrySelftest().ok);assert.equal(goals.length,16);assert.equal(listCases().length,24);assert.equal(selection.calibration.length,5);assert.equal(selection.remaining.length,19);assert.equal(new Set(disposition.map(d=>d.id)).size,139);assert.equal(mechanicalDisposition().length,85)})
test('顺序及配对键与臂无关，专测无 A',()=>{for(const g of goals){const rows=listCases().filter(r=>r.key===g.key);if(g.pool==='paired'){assert.equal(rows[0].pairKey,rows[1].pairKey);assert.equal(rows.map(r=>r.arm).join(''),['Q01','Q02','Q05','Q07'].includes(g.key)?'AB':'BA')}else assert.deepEqual(rows.map(r=>r.arm),['B'])}})
