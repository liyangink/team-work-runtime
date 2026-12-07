import test from 'node:test'
import assert from 'node:assert/strict'
import {freezePackage,createCell} from './isolation.mjs'
import {armParser} from './arm-parser.mjs'
import {createGuard} from './guard.mjs'
import {createBudget} from './budget.mjs'
import {isolationProbe} from './sandbox.mjs'
test('双冻结对照真实包、模式、依赖及正面资源',()=>{assert.throws(()=>freezePackage({arm:'A',commit:'main'}));const A=freezePackage({arm:'A'}),B=freezePackage({arm:'B'});try{assert.equal(A.manifest.packFiles.length,76);assert.equal(B.manifest.packFiles.length,103);assert.notEqual(A.packageDigest,B.packageDigest);assert.equal(A.dependencyDigest,B.dependencyDigest);for(const f of [A,B]){const c=createCell(f);try{assert.ok(c.verify());assert.ok(isolationProbe(c).ok);assert.equal(Object.keys(c.publicDigests).filter(p=>p.includes('team-work-v3/references')).length,f.arm==='A'?4:0)}finally{c.cleanup()}}}finally{A.cleanup();B.cleanup()}})
test('A 只使用旧参数观察，B 实际冻结 parser，禁止根漂移',async()=>{for(const arm of ['A','B']){const f=freezePackage({arm});try{const p=await armParser(arm,f.runtime),c=createCell(f),identity={sessionId:'sample',admitted:true,role:'lead',historical:false};try{const g=createGuard({cell:c,...p,taskSet:new Set(),findDispatch:()=>null,getIdentity:()=>identity});assert.throws(()=>g.checkRoot(['--project-root','/sample-other','help']));assert.throws(()=>g.authorize('read',{file_path:c.runtime+'/runtime-v3/cli.mjs'},identity));assert.doesNotThrow(()=>g.authorize('tw',{args:['help']},identity))}finally{c.cleanup()}}finally{f.cleanup()}}})
test('离线账允许脚本而拒绝收费请求',()=>{const b=createBudget().open({runId:'offline'});try{assert.doesNotThrow(()=>b.reserve('scriptedRequests'));assert.throws(()=>b.reserve('requests'))}finally{b.close()}})
