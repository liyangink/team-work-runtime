// 原套件按行为拆分；公共夹具不注册测试。
import { assert, commands, examples, fixture, names, parseCommand, publicParameters, refused, successful, test, tree } from "./support/help-recovery-ops.mjs"


test("运维短帮助与实际 parser 同源，零写且不公开内部 dispatch-abort",async t=>{
 const f=await fixture(t),before=await tree(f.cell),root=successful(await f.call(['help']));assert.ok(!root.commands['dispatch-abort'])
 for(const [cmd,d] of Object.entries(commands)){const h=successful(await f.call(['help',cmd]));assert.equal(h.complete,true);assert.deepEqual(await f.call([cmd,'--help']),h);assert.deepEqual(h.parameters.map(p=>p.flag),publicParameters(cmd).map(p=>p.flag));for(const e of d.examples)assert.equal(parseCommand(e.args,{allowGlobal:false}).kind,'command');assert.doesNotMatch(JSON.stringify(h),/permissionClaims|--access\b|--user-direction/)}
 const refresh=successful(await f.call(['help','refresh-artifacts'])),restore=successful(await f.call(['help','restore']));assert.match(root.commands['refresh-artifacts'],/先签.*再按人答登记/);assert.match(refresh.notes.join(' '),/先调用本命令签发 artifact-refresh 原卡，不必先等同意.*准备不换材料版、不覆盖磁盘.*不能用口头确认或 restore 代替原卡/);assert.match(refresh.notes.join(' '),/status <task>.*status <task> --report <reportId@ver>.*restore --task <task> --path <实际文件> --list.*仅见旧摘要就比较摘要.*不搜任务内部、宿主 profile/);assert.match(refresh.notes.join(' '),/changes.*kind\/size\/mode.*bytesChanged.*choices 原序号.*获本次答复后才 tw decide/);assert.match(restore.notes.join(' '),/保留现盘字节.*refresh-artifacts 签刷新卡/);assert.ok(Buffer.byteLength(JSON.stringify(refresh))<=2600);assert.ok(Buffer.byteLength(JSON.stringify(restore))<=2200);
 assert.deepEqual(await tree(f.cell),before)
})
test("运维命令未知选项和游离值均在业务前拒绝，真实根不写入", async (t) => {
  const f = await fixture(t)
  const before = await tree(f.cell)
  for (const command of names) {
    const args = commands[command].examples[0].args
    for (const invalid of [[...args, "--unknown-fixture", "x"], [args[0], "unbound-value", ...args.slice(1)]]) {
      const r = refused(await f.call(invalid), "USAGE")
      assert.ok(r.issues.some(i => ["unknown-flag", "positional-token"].includes(i.rule)), command)
    }
  }
  assert.deepEqual(await tree(f.cell), before)
})
