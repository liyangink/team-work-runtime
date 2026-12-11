// 原套件按行为拆分；公共夹具不注册测试。
import { FLOW_POLICY, FLOW_WORKFLOW, IMPL_POLICY, IMPL_WORKFLOW, assert, autoCaller, caller, cardView, corruptLeadRule, corruptMemberRule, decisionView, makeProject, mkdir, mkdtemp, mock, openTask, openTaskRaw, path, rawPublicTw, readFile, rm, test, tmpdir, writeFile, writeRule } from "../support/runtime-v3-rules-lazy.mjs"


// 真正跨边的单次调用可能返回后继就绪或缺范围，不以最终 stop 猜有没有发生进展。
for(const mode of ['blocked','ready','card'])test('实际阶段前进规则：'+mode,async t=>{
  const workflow=structuredClone(FLOW_WORKFLOW),policy=structuredClone(FLOW_POLICY);if(mode==='card'){workflow.stages[1].teamScene='e2e';policy.scenes.e2e={};policy.e2eTemplate=[{packageId:'actual-template',outputRefs:['artifact:e2e-design'],completionCriteria:['真实端到端计划'],dependsOn:[]}]}
  const root=await makeProject({workflow,policy});t.after(()=>rm(root,{recursive:true,force:true}))
  const packageRoot=await mkdtemp(path.join(tmpdir(),'tw-advance-package-')),userRulesRoot=await mkdtemp(path.join(tmpdir(),'tw-advance-user-'));t.after(()=>Promise.all([packageRoot,userRulesRoot].map(p=>rm(p,{recursive:true,force:true}))))
  const write=async(dir,file,text)=>{const target=path.join(dir,file);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,text)}
  const base='包内原进展正文，不重述业务规则。',user='公共实际进展正文。',project='项目追加进展正文。',decision='项目决定后置完整原事实。'
  await write(packageRoot,'team-work/rules/lead/progress/index.md',base);await write(userRulesRoot,'lead/progress/index.md',user);await writeRule(root,'lead/progress/index.md',project);await writeRule(root,'lead/decision/project.md','<!-- confirmation-facts:begin -->\n'+decision+'\n<!-- confirmation-facts:end -->')
  const name='point-advance',call=caller(root),opts={projectRoot:root,packageRoot,userRulesRoot},raw=(cmd,...rest)=>rawPublicTw([cmd,'--task',name,...rest],opts),approve=async r=>{const c=decisionView(r,'intent');assert.ok(c,JSON.stringify(r));const pick=c.choices.find(x=>x.label==='确认开始');assert.ok(pick);assert.equal((await call(['decide','--task',name,'--decision-id',c.decisionId,'--choice',String(pick.n)])).ok,true)}
  await openTaskRaw(root,name,{objective:'真实跨阶段进展',entry:null,extra:mode==='ready'?['--successors',JSON.stringify([{from:'research',to:'implementation',outcome:'pass',writable:['src.mjs:source']}])]:[]});assert.equal((await call(['plan','--task',name,'--no-files'])).ok,true);await approve(await raw('dispatch-plan'))
  const d=await call(['dispatch-plan','--task',name]);assert.equal(d.waves[0].role,'owner');await call(['deliver','--task',name,'--key',d.waves[0].dispatchKey,'--outcome','delivered','--summary','实际完成调研']);const c=await call(['dispatch-plan','--task',name]);assert.equal(c.waves[0].role,'challenger');await call(['review','--task',name,'--key',c.waves[0].dispatchKey,'--recommendation','accept','--summary','实际独审调研通过'])
  const journal=()=>readFile(path.join(root,'.team-work/tasks',name,'journal.jsonl'),'utf8'),before=await journal(),advanced=await raw('dispatch-plan');assert.equal(advanced.stage,'implementation',JSON.stringify(advanced));assert.deepEqual(advanced.advanced,[{from:'research',to:'implementation',outcome:'pass'}]);assert.ok(['committed','partial'].includes(advanced.receipt.effect));assert.equal(advanced.stop,mode==='ready'?'needs-brief':mode==='card'?'awaiting-user':'blocked',JSON.stringify(advanced));if(mode==='card'){assert.ok(advanced.pendingDecisions.some(c=>c.kind==='intent'));assert.equal(advanced.leadRule.split(decision).length-1,1)}else assert.doesNotMatch(advanced.leadRule,new RegExp(decision));assert.ok(advanced.leadRule.includes(user+'\n\n'+project),advanced.leadRule);assert.doesNotMatch(advanced.leadRule,new RegExp(base));assert.equal(advanced.leadRule.split(user).length-1,1);assert.equal(advanced.leadRule.split(project).length-1,1)
  const after=await journal();assert.notEqual(after,before);assert.equal(after.trim().split('\n').map(JSON.parse).filter(e=>e.type==='stage-advanced').length,1)
  for(const cmd of ['status','gate','dispatch-plan']){const repeated=await raw(cmd);assert.equal(repeated.advanced,undefined);assert.equal(repeated.leadRule,undefined);assert.deepEqual(await journal(),after)}
  if(mode==='ready'){await rm(path.join(userRulesRoot,'lead/progress/index.md'));const resolved=await rawPublicTw(['rules','lead','progress'],opts);assert.ok(resolved.leadRule.includes(base+'\n\n'+project));await write(userRulesRoot,'lead/progress/index.md','   \n');const empty=await rawPublicTw(['rules','lead','progress'],opts);assert.doesNotMatch(empty.leadRule,new RegExp(base));assert.match(empty.leadRule,new RegExp(project));assert.deepEqual(await journal(),after)}
  if(mode==='blocked'){const plan=await raw('plan','--path','src.mjs');assert.equal(plan.ok,true);const newCard=plan.status==='awaiting-user'?plan:await raw('dispatch-plan');assert.equal(newCard.status,'awaiting-user');assert.match(newCard.leadRule,new RegExp(decision));assert.doesNotMatch(newCard.leadRule,new RegExp(project));const repeated=await raw('dispatch-plan');assert.equal(repeated.leadRule,undefined)}
})

test("dispatch-plan 路径惰性化：推进到派发点恰好一次成员规则 I/O，stop 路径零", async () => {
  const projectRoot = await makeProject({ workflow: IMPL_WORKFLOW, policy: IMPL_POLICY })
  await corruptMemberRule(projectRoot)
  const call = autoCaller(projectRoot)

  const warns = []
  mock.method(console, "warn", (...args) => warns.push(args.join(" ")))
  const io = () => warns.length

  // ① 任务不存在：零成员规则 I/O
  const ghost = await call(["dispatch-plan", "--task", "ghost-t"])
  assert.equal(ghost.ok, false)
  assert.equal(io(), 0, "任务不存在路径零成员规则 I/O")

  // ② 派发：恰好 1 次
  await openTask(projectRoot, "plan-t", { objective: "实现模块 X", entry: "implementation" })
  const plan = await call(["dispatch-plan", "--task", "plan-t", "--fixture-plan", "src.mjs:source"])
  assert.equal(plan.stop, null)
  assert.equal(plan.waves.length, 1)
  assert.equal(io(), 1, "dispatch-plan 派发路径恰好 1 次成员规则 I/O")
  assert.match(plan.waves[0].prompt, /不盲目接受派单提供的信息/, "dispatch-plan 派单注入规则")

  // ③ 已派发未交付再 dispatch-plan：wait-inflight stop，在途重建恰好 1 次
  const inflight = await call(["dispatch-plan", "--task", "plan-t"])
  assert.equal(inflight.stop, "wait-inflight")
  assert.equal(io(),1,"在途重验只读原冻结正文，不重读规则")
  assert.match(inflight.inflight[0].prompt, /不盲目接受派单提供的信息/, "dispatch-plan 在途重建注入规则")
})

test("awaiting-user 静止路径（意图确认卡）零成员规则 I/O，确认后派发恰好一次", async () => {
  const projectRoot = await makeProject({ workflow: IMPL_WORKFLOW, policy: IMPL_POLICY })
  await corruptMemberRule(projectRoot)
  const call = autoCaller(projectRoot)
  await openTaskRaw(projectRoot, "intake-lazy-t", { objective: "实现模块 X", entry: "implementation" })

  const warns = []
  mock.method(console, "warn", (...args) => warns.push(args.join(" ")))
  const io = () => warns.length

  // open 出意图确认卡（awaiting-user 静止 stop，不派发）：静止渲染路径零成员规则 I/O。
  const r = await caller(projectRoot)(["dispatch-plan", "--task", "intake-lazy-t", "--fixture-plan", "src.mjs:source"])
  assert.equal(r.stop, "awaiting-user")
  assert.equal(r.waves.length, 0)
  assert.ok(cardView(r).decisionId, "决定卡在 card 下（首签归 open/dispatch 通道）")
  assert.equal(io(), 0, "意图确认静止卡零成员规则 I/O")

  // 确认后真正派发：恰好 1 次
  await call(["decide", "--task", "intake-lazy-t", "--choice", "1", "--decision-id", cardView(r).decisionId])
  const d = await call(["dispatch-plan", "--task", "intake-lazy-t", "--fixture-plan", "src.mjs:source"])
  assert.equal(d.stop, null)
  assert.equal(d.waves.length, 1)
  assert.equal(io(), 1, "确认后派发恰好 1 次成员规则 I/O")
  assert.match(d.waves[0].prompt, /不盲目接受派单提供的信息/, "确认后派发注入规则")
})

test("确认卡独立规则惰性：未到决定点零读取，实际卡各读一次且固定底线不依赖定制规则", async (t) => {
  const root = await makeProject({ workflow: IMPL_WORKFLOW, policy: IMPL_POLICY })
  const { rm } = await import("node:fs/promises")
  t.after(() => rm(root, { recursive: true, force: true }))
  await corruptMemberRule(root)
  await corruptLeadRule(root, "decision")
  const warnings = []
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")))
  const counts = () => [warnings.filter((w) => w.includes("rules/common/index.md")).length, warnings.filter((w) => w.includes("lead/decision/index.md")).length]
  const name = "confirmation-rules", call = caller(root)
  await openTaskRaw(root, name, { entry: "implementation" })
  await call(["run", "--task", name])
  await call(["gate", "--task", name])
  assert.deepEqual(counts(), [0, 0])
  const first = await call(["dispatch-plan", "--task", name, "--fixture-plan", "src.mjs:source", "--json"])
  assert.equal(cardView(first).factsVersion,3)
  assert.deepEqual(counts(), [0, 1], "签卡只读一次决定点规则，不读成员规则")
  assert.match(first.leadRule, /完整列事实.*原 choices.*实际答复/)
  assert.doesNotMatch(first.leadRule, /关键阻碍和未验证项|推荐哪项/, "意图卡不附人工审阅短段")
  const run = await call(["run", "--task", name])
  assert.deepEqual(counts(),[0,1],"只读查询不再注入决定呈现规则")
  assert.deepEqual(run.facts, cardView(first).facts)
  assert.deepEqual(run.choices, cardView(first).choices)
  await call(["decide", "--task", name, "--decision-id", cardView(first).decisionId, "--choice", "1"])
  assert.deepEqual(counts(),[0,1],"决定回执不附新提示")
  const wave = await call(["dispatch-plan", "--task", name, "--json"])
  assert.equal(wave.stop, null)
  assert.deepEqual(counts(),[1,1],"成员规则仍只在真实派发读取")
})

test("blocked 卡路径（门失败且非人工阻塞）零成员规则 I/O", async () => {
  const projectRoot = await makeProject({ workflow: FLOW_WORKFLOW, policy: FLOW_POLICY })
  await corruptMemberRule(projectRoot)
  const call = autoCaller(projectRoot)
  // workflow 模式（entry null）：无 through-stage 人工门，gate 失败即 blocked（而非 awaiting-user）
  await openTask(projectRoot, "blk-t", { objective: "实现模块 X", entry: null })

  const warns = []
  mock.method(console, "warn", (...args) => warns.push(args.join(" ")))
  const io = () => warns.length

  // ① research 阶段完整收敛（派发 ×2），advance 直达 implementation 派发点
  const r1 = await call(["dispatch-plan", "--task", "blk-t", "--fixture-plan", "none"])
  assert.equal(r1.stop, null)
  assert.equal(io(), 1, "research 派发恰好 1 次成员规则 I/O")
  await call(["deliver", "--task", "blk-t", "--key", r1.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成"])
  const rc = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(rc.waves[0].role, "challenger")
  assert.equal(io(), 2, "research 评审派发恰好 1 次成员规则 I/O")
  await call(["review", "--task", "blk-t", "--key", rc.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "通过"])
  const adv = await call(["dispatch-plan", "--task", "blk-t", "--fixture-plan", "src.mjs:source"])
  assert.equal(adv.stop, null)
  assert.equal(adv.stage, "implementation")
  assert.equal(adv.waves[0].role, "owner")
  assert.equal(io(), 3, "advance 转移零成员规则 I/O，落点派发恰好 1 次")

  // ② 新协议：fail 首先形成可修复欠账。只读 run/gate 不派波，也不读成员规则；技术条件未齐不签门。
  await writeFile(path.join(projectRoot, "src.mjs"), "export const x = 1", "utf8")
  const failed = await call(["deliver", "--task", "blk-t", "--key", adv.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "检查失败", "--paths", "src.mjs", "--checks", '[{"name":"lint","result":"fail"}]'])
  assert.equal(failed.accepted, true)
  await call(["run", "--task", "blk-t"])
  const gate = await call(["gate", "--task", "blk-t"])
  assert.equal(gate.preHumanReady, false)
  assert.match(gate.blockers.map((x) => x.requirement).join(), /lint/)
  assert.equal(io(), 3, "失败欠账只读投影零成员规则 I/O")

  const repair = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(repair.waves[0].role, "owner")
  assert.equal(repair.waves[0].kind, "respond")
  assert.equal(io(), 4, "真实修复派发恰好 1 次成员规则 I/O")
  await writeFile(path.join(projectRoot, "src.mjs"), "export const x = 2", "utf8")
  assert.equal((await call(["deliver", "--task", "blk-t", "--key", repair.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成修复", "--paths", "src.mjs", "--checks", '[{"name":"lint","result":"pass"}]'])).accepted, true)
  const c = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(c.waves[0].role, "challenger")
  assert.equal(io(), 5, "修复后才派独立评审，恰好 1 次成员规则 I/O")
  assert.equal((await call(["review", "--task", "blk-t", "--key", c.waves[0].dispatchKey, "--recommendation", "accept", "--summary", "通过"])).accepted, true)
  assert.equal((await call(["gate", "--task", "blk-t"])).passed, true)

  // ③ 已有有效组合但磁盘暂时偏离，门禁不能通过：只读 stop 路径仍然零成员规则 I/O。
  await writeFile(path.join(projectRoot, "src.mjs"), "临时偏离", "utf8")
  const b = await call(["run", "--task", "blk-t"])
  const staleGate = await call(["gate", "--task", "blk-t"])
  assert.equal(staleGate.passed, false)
  assert.match(staleGate.blockers.map((x) => x.requirement).join(), /磁盘内容与登记摘要不一致/, "blocker 指明实际物料不一致")
  assert.equal(io(), 5, "只读投影仍不读成员规则")
  const stopped = await call(["dispatch-plan", "--task", "blk-t"])
  assert.equal(stopped.stop, "blocked", JSON.stringify({ runStatus: b.status, wave: b.wave, stop: stopped.stop, waves: stopped.waves?.map(w => ({ role: w.role, kind: w.kind, writable: w.writable, effect: w.effect })), failures: staleGate.failures?.map(f => f.name) }))
  assert.deepEqual(stopped.waves, [])
  assert.equal(io(), 5, "blocked 卡路径零成员规则 I/O")
})

test("热变语义：项目规则修改和删除作用于新派单，不改变已冻结正文", async () => {
  const projectRoot = await makeProject({ workflow: IMPL_WORKFLOW, policy: IMPL_POLICY })
  await writeRule(projectRoot, "common/index.md", "## 规范\n\n- 第一版覆盖条目")
  const call = autoCaller(projectRoot)
  await openTask(projectRoot, "hot-t", { objective: "实现模块 X", entry: "implementation" })

  const d = await call(["dispatch-plan", "--task", "hot-t", "--fixture-plan", "src.mjs:source"])
  assert.match(d.waves[0].prompt, /第一版覆盖条目/, "首次派发注入当前规则")
  assert.doesNotMatch(d.waves[0].prompt, /第二版覆盖条目/, "新内容尚未写入")

  // 交付后修改规则文件，respond 续派（同一任务第二次派发）应读到新内容
  await writeFile(path.join(projectRoot, "src.mjs"), "export const x = 1", "utf8")
  await call(["deliver", "--task", "hot-t", "--key", d.waves[0].dispatchKey, "--outcome", "delivered", "--summary", "完成", "--paths", "src.mjs"])
  const c = await call(["dispatch-plan", "--task", "hot-t"])
  await call(["review", "--task", "hot-t", "--key", c.waves[0].dispatchKey, "--recommendation", "rework", "--summary", "返工", "--findings", '[{\"severity\":\"risk\",\"statement\":\"返工\",\"disposition\":\"must-fix\",\"scope\":{\"kind\":\"all-covered\"}}]'])
  await writeRule(projectRoot, "common/index.md", "## 规范\n\n- 第二版覆盖条目")
  const rw = await call(["dispatch-plan", "--task", "hot-t", "--fixture-plan", "src.mjs:source"])
  assert.equal(rw.waves[0].kind, "respond")
  assert.match(rw.waves[0].prompt, /第二版覆盖条目/, "修改规则文件后下次派发生效（热变）")
  assert.doesNotMatch(rw.waves[0].prompt, /第一版覆盖条目/, "旧内容不残留（无模块级缓存）")
  // 项目规则热变不追溯冻结的增量/全量派单。删除后下一次新派单则完全不注入两版条目。
  await rm(path.join(projectRoot, ".team-work/rules/common/index.md"))
  const inflight = await call(["dispatch-plan", "--task", "hot-t"])
  assert.equal(inflight.stop, "wait-inflight")
  for (const key of ["prompt", "promptFull", "promptDigest", "promptFullDigest"]) assert.equal(inflight.inflight[0][key], rw.waves[0][key], "冻结正文不追溯：" + key)
  await openTask(projectRoot, "hot-after-delete", { entry: "implementation" })
  const next = await call(["dispatch-plan", "--task", "hot-after-delete", "--fixture-plan", "next.mjs:source"])
  assert.doesNotMatch(next.waves[0].prompt, /第一版覆盖条目|第二版覆盖条目/)
})
