import test from 'node:test'
import assert from 'node:assert/strict'
import {verifyPrivateClassification} from './privacy.mjs'
test('三类私有值保持零连接拦截、命中位置摘要不含原值',async()=>{const r=await verifyPrivateClassification();assert.equal(r.ok,true);assert.equal(r.externalRequests,0);assert.equal(r.checks.length,3);assert.equal(r.seamChecks.length,4)})
