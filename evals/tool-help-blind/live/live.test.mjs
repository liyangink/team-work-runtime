import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import {ownedRoot} from '../core/physical.mjs'
import {openBatchLedger} from '../core/budget.mjs'
import {simulationApproval} from '../verify/accounting.mjs'
import {runLiveBatch} from './batch.mjs'
import {parseReply} from './wire.mjs'
test('有限批持久预约、重启与唯一收费请求对账',()=>{const own=ownedRoot(fs.realpathSync(os.tmpdir()),'blind-ledger-unit-');try{const approval=simulationApproval('calibration'),l=openBatchLedger(own.root,approval);l.start({id:'Q03-B',runId:'sample-run'});const q={runId:'sample-run',requestId:'request',route:approval.target.route,wireDigest:'a'.repeat(64),inputBound:1000,outputBound:50};l.reserve(q);l.sent(q.requestId);const restarted=openBatchLedger(own.root,approval);assert.equal(restarted.snapshot().requests.request.state,'sent');assert.throws(()=>restarted.reserve(q));restarted.settle(q.requestId,{inputTokens:100,outputTokens:12});assert.equal(restarted.snapshot().runs['sample-run'].spend.micros,124);assert.equal(restarted.closeRun('sample-run').closed,true);assert.throws(()=>restarted.start({id:'Q03-B',runId:'another'}))}finally{own.remove()}})
test('本轮实际入口无授权停止、不加载认证',async()=>assert.rejects(()=>runLiveBatch({batch:'calibration'}),/LIVE_APPROVAL_REQUIRED/))
test('合成服务 usage 缓存和推理是子量，不重复加进 I/O',()=>{const r=parseReply({model:'glm-5.3-flash',choices:[{finish_reason:'stop',message:{role:'assistant',content:'合成回复'}}],usage:{prompt_tokens:100,completion_tokens:20,prompt_tokens_details:{cached_tokens:70},completion_tokens_details:{reasoning_tokens:8}}},{model:'glm-5.3-flash'});assert.deepEqual(r.usage,{inputTokens:100,outputTokens:20,cacheReadTokens:70,cacheWriteTokens:null,reasoningTokens:8})})
