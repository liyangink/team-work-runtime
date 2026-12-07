import test from 'node:test'
import assert from 'node:assert/strict'
import {parseRunOptions,registry} from '../run.mjs'
test('默认只离线，固定选择不接纳历史 ID、任意输出或模型目标',()=>{assert.equal(parseRunOptions([],{}).mode,'offline');assert.equal(registry().specs.length,24);for(const argv of [['--id','A01'],['--report','results/old.json'],['--target','other'],['--mode','live'],['--batch','remaining']])assert.throws(()=>parseRunOptions(argv,{}))})
