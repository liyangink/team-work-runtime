// 原套件按行为拆分；公共夹具不注册测试。
import { SCENES, SCENE_POLICY, SCENE_WORKFLOW, assert, autoCaller, composeLines, composeMemberRules, createClarityGuidanceReader, fsPromises, lockedWorkflowContract, makeProject, makeRoot, mkdir, mock, openTask, pairs, path, readFile, requiredClarityText, resetUserRules, resolveLead, resolveLeadGeneralRules, resolveMember, resolveMemberRules, rm, shortReviewClarityText, splitDecisionRules, syncBuiltinESMExports, test, writeAt, writeDefinition, writeFile, writePackageRule, writeProjectRule } from "./support/runtime-v3-rules.mjs"


test("成员规则只取 ## 规范/## 红线/## 建议 标题下的正文，其他内容不注入", async (t) => {
  const pkg = await makeRoot(t)
  await writePackageRule(pkg, "owner/README.md", [
    "# 角色规则",
    "",
    "标题外前言不注入。",
    "",
    "## 规范",
    "",
    "- 规范条目一",
    "",
    "### 子标题留在正文",
    "",
    "- 规范条目二",
    "",
    "## 红线",
    "",
    "- 红线条目",
    "",
    "## 建议",
    "",
    "- 建议条目",
    "",
    "## 其他",
    "",
    "- 其他段不注入",
  ].join("\n"))
  // CRLF 文件：解析后正文不混入回车
  await writePackageRule(pkg, "owner/design/index.md", "## 规范\r\n\r\n- CRLF 条目\r\n")
  const rules = await resolveMember({ role: "owner", teamScene: "design", packageRoot: pkg, teamScenes: ["design"] })
  assert.deepEqual(pairs(rules), ["role:owner/README.md", "role-scene:owner/design/index.md"])
  assert.deepEqual(rules[0].sections, {
    规范: "- 规范条目一\n\n### 子标题留在正文\n\n- 规范条目二",
    红线: "- 红线条目",
    建议: "- 建议条目",
  })
  assert.deepEqual(rules[1].sections, { 规范: "- CRLF 条目", 红线: "", 建议: "" })
  assert.equal(composeMemberRules(rules), composeLines(
    "## 规范", "",
    "- 规范条目一", "",
    "### 子标题留在正文", "",
    "- 规范条目二", "",
    "- CRLF 条目", "",
    "## 红线", "",
    "- 红线条目", "",
    "## 建议", "",
    "- 建议条目",
  ))
})

test("成员规则来源顺序为 角色 → 角色×场景 → 场景公共 → 公共通用，类内按文件名排序", async (t) => {
  const pkg = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 公共通用 I")
  await writePackageRule(pkg, "common/zzz.md", "## 规范\n\n- 公共通用 Z")
  await writePackageRule(pkg, "common/design.md", "## 规范\n\n- 场景公共")
  await writePackageRule(pkg, "owner/README.md", "## 规范\n\n- 角色根")
  await writePackageRule(pkg, "owner/design/index.md", "## 规范\n\n- 角色场景 I")
  await writePackageRule(pkg, "owner/design/notes.md", "## 规范\n\n- 角色场景 N")
  await writePackageRule(pkg, "owner/test/index.md", "## 规范\n\n- 其他场景不注入")
  await writePackageRule(pkg, "challenger/README.md", "## 规范\n\n- 其他角色不注入")
  const rules = await resolveMember({ role: "owner", teamScene: "design", packageRoot: pkg, teamScenes: ["design", "test"] })
  assert.deepEqual(pairs(rules), [
    "role:owner/README.md",
    "role-scene:owner/design/index.md",
    "role-scene:owner/design/notes.md",
    "scene:common/design.md",
    "common:common/index.md",
    "common:common/zzz.md",
  ])
  assert.equal(composeMemberRules(rules), composeLines(
    "## 规范", "",
    "- 角色根", "",
    "- 角色场景 I", "",
    "- 角色场景 N", "",
    "- 场景公共", "",
    "- 公共通用 I", "",
    "- 公共通用 Z",
  ))
})

test("场景隔离：场景文只进同名场景且只注入一次，其他场景文件完全不注入", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  for (const scene of ["design", "implementation", "code-review"]) await writePackageRule(pkg, "common/" + scene + ".md", "## 规范\n\n- 场景文 " + scene)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 公共通用")
  await writePackageRule(pkg, "common/extra.md", "## 规范\n\n- 场景名之外的通用文")
  // 项目层同样按完整集合分类：项目新增的其他场景文件不串入本次派单
  await writeProjectRule(project, "common/e2e.md", "## 规范\n\n- 项目新增的场景文 e2e")
  await writeProjectRule(project, "common/notes.md", "## 规范\n\n- 项目新增的通用文")
  const teamScenes = ["design", "implementation", "code-review", "e2e"]
  const design = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes })
  const implementation = await resolveMember({ role: "owner", teamScene: "implementation", projectRoot: project, packageRoot: pkg, teamScenes })
  assert.deepEqual(pairs(design), ["scene:common/design.md", "common:common/extra.md", "common:common/index.md", "common:common/notes.md"])
  assert.deepEqual(pairs(implementation), ["scene:common/implementation.md", "common:common/extra.md", "common:common/index.md", "common:common/notes.md"])
  assert.equal(design.filter((rule) => rule.source === "scene").length, 1, "当前场景文只注入一份")
  assert.ok(!pairs(design).some((pair) => pair.includes("implementation") || pair.includes("code-review") || pair.includes("e2e")), "其他场景零注入：" + pairs(design).join(" | "))
})

test("完整 teamScene 集合缺省时取自工作流定义：项目优先、包内回退；两层都缺时警告并按空集判定", async (t) => {
  const pkg = await makeRoot(t)
  await writePackageRule(pkg, "common/alpha.md", "## 规范\n\n- 场景文 alpha")
  await writePackageRule(pkg, "common/beta.md", "## 规范\n\n- 场景文 beta")
  await writePackageRule(pkg, "common/gamma.md", "## 规范\n\n- 通用文 gamma")
  await writeDefinition(pkg, ["alpha", "beta"])
  const project = await makeRoot(t)
  await writeDefinition(project, ["alpha", "beta"])
  const fromProject = await resolveMember({ role: "owner", teamScene: "beta", projectRoot: project, packageRoot: pkg })
  assert.deepEqual(pairs(fromProject), ["scene:common/beta.md", "common:common/gamma.md"])

  // 项目根没有定义：回退包内定义，分类口径不变
  const bare = await makeRoot(t)
  const fromPackage = await resolveMember({ role: "owner", teamScene: "beta", projectRoot: bare, packageRoot: pkg })
  assert.deepEqual(pairs(fromPackage), ["scene:common/beta.md", "common:common/gamma.md"])

  // 两层定义都缺：按空集判定并警告；当前场景同名文件仍只注入一次
  const noDefinition = await makeRoot(t)
  await writePackageRule(noDefinition, "common/alpha.md", "## 规范\n\n- 无定义时的 alpha")
  await writePackageRule(noDefinition, "common/beta.md", "## 规范\n\n- 无定义时的 beta")
  const warns = []
  mock.method(console, "warn", (...args) => warns.push(args.join(" ")))
  const fallback = await resolveMember({ role: "owner", teamScene: "beta", projectRoot: bare, packageRoot: noDefinition })
  assert.equal(warns.length, 1, "集合缺失恰好一次警告：" + warns.join(" | "))
  assert.match(warns[0], /teamScene 集合/)
  assert.deepEqual(pairs(fallback), ["scene:common/beta.md", "common:common/alpha.md"])
})

test("同路径追加：基线层正文在前、项目同标题内容在后；项目只能增补不能删除基线默认", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 包内规范")
  await writePackageRule(pkg, "owner/README.md", "## 规范\n\n- 包内角色规范\n\n## 红线\n\n- 包内角色红线")
  await writeProjectRule(project, "common/index.md", "## 规范\n\n- 项目规范补充")
  await writeProjectRule(project, "owner/README.md", "## 红线\n\n- 项目角色红线补充")
  await writeProjectRule(project, "owner/design/notes.md", "## 建议\n\n- 项目新增角色场景建议")
  const rules = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] })
  assert.deepEqual(pairs(rules), ["role:owner/README.md", "role-scene:owner/design/notes.md", "common:common/index.md"])
  assert.deepEqual(rules[0].sections, {
    规范: "- 包内角色规范",
    红线: "- 包内角色红线\n\n- 项目角色红线补充",
    建议: "",
  })
  assert.equal(rules[1].sections.建议, "- 项目新增角色场景建议")
  assert.equal(rules[2].sections.规范, "- 包内规范\n\n- 项目规范补充")
  assert.equal(composeMemberRules(rules), composeLines(
    "## 规范", "",
    "- 包内角色规范", "",
    "- 包内规范", "",
    "- 项目规范补充", "",
    "## 红线", "",
    "- 包内角色红线", "",
    "- 项目角色红线补充", "",
    "## 建议", "",
    "- 项目新增角色场景建议",
  ))

  // 包内根与项目根相同、但尚无新项目规则树：出厂正文仍只读一份
  const sameRoot = await resolveMember({ role: "owner", teamScene: "design", projectRoot: pkg, packageRoot: pkg, teamScenes: ["design"] })
  assert.equal(sameRoot[0].sections.规范, "- 包内角色规范")
  assert.equal(sameRoot[0].sections.红线, "- 包内角色红线")
  assert.equal(composeMemberRules(sameRoot).split("- 包内角色规范").length - 1, 1, "同一正文只出现一次")
})

test("同一上层根也读取独立项目追加；显式用户根与项目规则树相同才跳过自身追加", async (t) => {
  const root = await makeRoot(t)
  const user = await makeRoot(t)
  const role = "owner/README.md", general = "lead/README.md"
  const points = ["decision", "dispatch", "progress"]
  const memberRule = (label) => "## 规范\n\n- " + label
  const memberOpts = { role: "owner", teamScene: "design", teamScenes: ["design"] }
  const opts = { packageRoot: root, projectRoot: root, userRulesRoot: null }
  await writePackageRule(root, role, memberRule("包内成员默认"))
  await writePackageRule(root, general, "包内 Lead 总则")
  for (const point of points) await writePackageRule(root, "lead/" + point + "/index.md", "包内时点 " + point)

  const check = async (userRulesRoot, baseline, additions) => {
    const options = { ...opts, userRulesRoot }
    const member = composeMemberRules(await resolveMember({ ...options, ...memberOpts }))
    assert.equal(member, "## 规范\n\n" + ["- " + baseline + "成员默认", ...(additions ? ["- 项目成员追加"] : [])].join("\n\n"))
    const sourceFiles = []
    const lead = await resolveLeadGeneralRules({ ...options, sourceFiles })
    assert.equal(lead.text, [baseline + " Lead 总则", ...(additions ? ["项目 Lead 追加"] : [])].join("\n\n"))
    const baseDir = baseline === "包内" ? path.join(root, "team-work/rules") : userRulesRoot
    const baseLayer = baseline === "包内" ? "package" : "user"
    const projectDir = path.join(root, ".team-work/rules")
    assert.deepEqual(sourceFiles.map(({ layer, path }) => [layer, path]), [
      [baseLayer, path.join(baseDir, general)], ...(additions ? [["project", path.join(projectDir, general)]] : []),
    ])
    for (const point of points) {
      const relative = "lead/" + point + "/index.md", sources = []
      const rules = await resolveLead({ ...options, kind: point, sourceFiles: sources })
      assert.equal(rules.length, 1)
      assert.equal(rules[0].text, [baseline + "时点 " + point, ...(additions ? ["项目时点追加 " + point] : [])].join("\n\n"))
      assert.deepEqual(sources.map(({ layer, path }) => [layer, path]), [
        [baseLayer, path.join(baseDir, relative)], ...(additions ? [["project", path.join(projectDir, relative)]] : []),
      ])
    }
  }
  await check(null, "包内", false)
  await writeProjectRule(root, role, memberRule("项目成员追加"))
  await writeProjectRule(root, general, "项目 Lead 追加")
  for (const point of points) await writeProjectRule(root, "lead/" + point + "/index.md", "项目时点追加 " + point)
  await check(null, "包内", true)
  await writeAt(user, role, memberRule("用户成员默认"))
  await writeAt(user, general, "用户 Lead 总则")
  for (const point of points) await writeAt(user, "lead/" + point + "/index.md", "用户时点 " + point)
  await check(user, "用户", true)

  // 同一最终规则树显式作为用户公共根时，不能再以项目身份追加。
  const sameTree = path.join(root, ".team-work/rules")
  const options = { ...opts, userRulesRoot: sameTree + "/../rules/" }
  assert.equal(composeMemberRules(await resolveMember({ ...memberOpts, ...options })), memberRule("项目成员追加"))
  const generalSources = []
  assert.deepEqual(await resolveLeadGeneralRules({ ...options, sourceFiles: generalSources }), { text: "项目 Lead 追加", sources: ["user"] })
  assert.deepEqual(generalSources.map(({ layer, path }) => [layer, path]), [["user", path.join(sameTree, general)]])
  for (const point of points) {
    const sources = []
    assert.equal((await resolveLead({ ...options, kind: point, sourceFiles: sources }))[0].text, "项目时点追加 " + point)
    assert.deepEqual(sources.map(({ layer, path }) => [layer, path]), [["user", path.join(sameTree, "lead", point, "index.md")]])
  }
})

test("旧项目树仅在包内身份时可读；只有旧项目目录或新旧并存都不探查旧项目规则", async (t) => {
  const pkg = await makeRoot(t), project = await makeRoot(t)
  const oldDir = path.join(project, "team-work/rules")
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 出厂规则")
  await writePackageRule(project, "common/index.md", "## 规范\n\n- 旧项目哨兵")
  await writePackageRule(project, "owner/legacy.md", "## 红线\n\n- 旧项目独有哨兵")
  const opts = { role: "owner", teamScene: "design", teamScenes: ["design"], packageRoot: pkg, projectRoot: project }
  // 仅测试内观测真实 fs/promises 调用，不给成员读取接口新增生产参数。
  const reads = [], dirs = [], read = fsPromises.readFile, list = fsPromises.readdir
  t.mock.method(fsPromises, "readFile", (file, ...args) => { reads.push(file); return read(file, ...args) })
  t.mock.method(fsPromises, "readdir", (dir, ...args) => { dirs.push(dir); return list(dir, ...args) })
  syncBuiltinESMExports()
  try {
    assert.equal(composeMemberRules(await resolveMember(opts)), "## 规范\n\n- 出厂规则")
    assert.ok(reads.includes(path.join(pkg, "team-work/rules/common/index.md")), "正确的包内实际读取已被观测")
    await writeProjectRule(project, "common/index.md", "## 规范\n\n- 新项目规则")
    assert.equal(composeMemberRules(await resolveMember(opts)), "## 规范\n\n- 出厂规则\n\n- 新项目规则")
    assert.ok(reads.includes(path.join(project, ".team-work/rules/common/index.md")))
    assert.ok(dirs.includes(path.join(project, ".team-work/rules/common")))
    assert.ok([...reads, ...dirs].every(file => file !== oldDir && !file.startsWith(oldDir + path.sep)), "旧项目树零文件读取和目录探查")
    await rm(path.join(project, ".team-work/rules"), { recursive: true })
    assert.equal(composeMemberRules(await resolveMember(opts)), "## 规范\n\n- 出厂规则", "删除新目录也不回退旧项目树")
    assert.ok([...reads, ...dirs].every(file => file !== oldDir && !file.startsWith(oldDir + path.sep)))
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

test("没有三标题的文件不注入：标题外正文与旧式条目前缀都不算规则（项目追加同理）", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/legacy.md", "- 红线：旧式无标题条目\n- 建议：旧式建议")
  await writePackageRule(pkg, "common/other.md", "## 其他\n\n- 不属于三段的条目")
  // 项目只写一句补充（不带三标题）：按同一口径不注入，需要注入时写在对应标题下
  await writeProjectRule(project, "owner/design/notes.md", "项目只写一句补充，没有标题")
  const rules = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] })
  assert.deepEqual(rules, [])
  assert.equal(composeMemberRules(rules), "")
})

test("卡上只输出非空段：顺序固定 规范 → 红线 → 建议，空段连标题一起省略", async (t) => {
  const pkg = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 建议\n\n- 只有建议")
  await writePackageRule(pkg, "owner/README.md", "## 红线\n\n- 只有红线")
  const rules = await resolveMember({ role: "owner", teamScene: "design", packageRoot: pkg, teamScenes: ["design"] })
  assert.equal(composeMemberRules(rules), composeLines("## 红线", "", "- 只有红线", "", "## 建议", "", "- 只有建议"))
})

test("读失败：包内条目静默跳过，项目追加失败警告一次且基线默认完整在场", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 包内通用规则")
  // "损坏" = 条目在场但 readFile 失败：同名目录（readFile 抛 EISDIR）模拟不可读
  await mkdir(path.join(pkg, "team-work", "rules", "common", "broken.md"), { recursive: true })
  const silent = []
  mock.method(console, "warn", (...args) => silent.push(args.join(" ")))
  const packageOnly = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] })
  assert.deepEqual(pairs(packageOnly), ["common:common/index.md"], "包内损坏条目缺席，派发不阻塞")
  assert.deepEqual(silent, [], "包内读失败静默；项目侧目录缺失同样静默")

  // 项目追加条目损坏：警告一次并跳过该追加，基线层仍完整
  await mkdir(path.join(project, ".team-work", "rules", "common", "index.md"), { recursive: true })
  const warns = []
  mock.method(console, "warn", (...args) => warns.push(args.join(" ")))
  const appended = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] })
  assert.equal(warns.length, 1, "项目追加损坏恰好一次警告：" + warns.join(" | "))
  assert.match(warns[0], /\.team-work\/rules\/common\/index\.md/, "警告指明具体文件")
  assert.match(warns[0], /已跳过该条项目追加/)
  assert.equal(appended[0].sections.规范, "- 包内通用规则")
})

test("无模块级缓存：每次调用重读，内容修改、新增与删除立即生效", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 第一版")
  const read = () => resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] })
  assert.equal((await read())[0].sections.规范, "- 第一版")
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 第二版")
  assert.equal((await read())[0].sections.规范, "- 第二版", "下次调用读到修改后的正文")
  await writeProjectRule(project, "common/index.md", "## 建议\n\n- 项目建议")
  assert.deepEqual((await read())[0].sections, { 规范: "- 第二版", 红线: "", 建议: "- 项目建议" }, "项目层新标题立即参与合并")
  await rm(path.join(pkg, "team-work", "rules", "common", "index.md"))
  assert.deepEqual((await read())[0].sections, { 规范: "", 红线: "", 建议: "- 项目建议" }, "包内删除后只剩项目追加")
  await rm(path.join(project, ".team-work", "rules", "common", "index.md"))
  assert.deepEqual(await read(), [], "两层都删除后整条缺席")
})

test("Lead 规则：按呈现时点整文件读取，不套三标题；同路径追加、库根说明不参与", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "lead/README.md", "库根说明不进入反吐通道")
  await writePackageRule(pkg, "lead/dispatch/index.md", "向用户简报派发内容。\n\n## 任意标题\n\n标题也原样保留。")
  await writePackageRule(pkg, "lead/dispatch/extra.md", "派发补充规则")
  await writePackageRule(pkg, "lead/progress/index.md", "进展时点规则")
  await writePackageRule(pkg, "lead/decision/index.md", "决定时点规则")
  await writeProjectRule(project, "lead/dispatch/index.md", "项目派发补充")
  const dispatch = await resolveLead({ kind: "dispatch", projectRoot: project, packageRoot: pkg })
  assert.deepEqual(pairs(dispatch), ["lead:lead/dispatch/extra.md", "lead:lead/dispatch/index.md"])
  assert.equal(dispatch[1].text, "向用户简报派发内容。\n\n## 任意标题\n\n标题也原样保留。\n\n项目派发补充", "Lead 通道不做三标题分段")
  assert.ok(!dispatch.some((rule) => rule.name === "lead/README.md"), "库根说明文件不注入")
  assert.deepEqual(pairs(await resolveLead({ kind: "progress", packageRoot: pkg })), ["lead:lead/progress/index.md"])
  assert.deepEqual(await resolveLead({ kind: "nope", packageRoot: pkg }), [], "无该时点目录时为空")
})

test("Lead 同名正文只做精确去重，区分 Markdown 缩进及真正的项目增补", async (t) => {
  const pkg = await makeRoot(t)
  const user = await makeRoot(t)
  const project = await makeRoot(t)
  const relative = "lead/dispatch/index.md"
  const text = "    引用示例\n\n第一条  \n第二条"
  await writePackageRule(pkg, relative, "不应在用户基线之上再附包内原文")
  await writeAt(user, relative, "\r\n" + text.replaceAll("\n", "\r\n") + "\r\n \r\n")
  await writeProjectRule(project, relative, "\n" + text + "\n")
  const rules = () => resolveLead({ kind: "dispatch", userRulesRoot: user, packageRoot: pkg, projectRoot: project })
  assert.equal((await rules())[0].text, text, "相同用户基线和项目正文仅留一份，缩进及行尾硬换行保留")
  const changed = text.slice(4)
  await writeProjectRule(project, relative, changed)
  assert.equal((await rules())[0].text, text + "\n\n" + changed, "首行缩进是正文差异，不能去重")
  await writeAt(user, relative, "")
  assert.equal((await rules())[0].text, changed, "用户明确清空仍替代包内基线")
  await rm(path.join(user, relative))
  await writePackageRule(pkg, relative, changed + "\r\n")
  assert.equal((await rules())[0].text, changed, "用户层缺失时，对包内回退基线同样去重")
})

test("空库返回空数组与空文本；角色、场景、时点键必须是单段标识", async (t) => {
  const pkg = await makeRoot(t)
  const project = await makeRoot(t)
  assert.deepEqual(await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] }), [])
  assert.equal(composeMemberRules([]), "")
  assert.equal(composeMemberRules(undefined), "")
  assert.deepEqual(await resolveMember({ role: "owner", projectRoot: project, packageRoot: pkg, teamScenes: [] }), [], "无场景键时只解析角色与公共通用两层")
  await assert.rejects(() => resolveMember({ teamScene: "design", packageRoot: pkg }), TypeError)
  await assert.rejects(() => resolveMember({ role: "../owner", packageRoot: pkg }), TypeError)
  await assert.rejects(() => resolveMember({ role: "owner", teamScene: "../design", packageRoot: pkg }), TypeError)
  await assert.rejects(() => resolveMember({ role: "owner", packageRoot: pkg, teamScenes: ["../design"] }), TypeError)
  await assert.rejects(() => resolveLead({ kind: "../dispatch", packageRoot: pkg }), TypeError)
})

test("短固定职责三角色、不可定制边界与实际工具入口",()=>{
 const owner=lockedWorkflowContract("owner"),challenger=lockedWorkflowContract("challenger"),expert=lockedWorkflowContract("expert")
 for(const [role,text]of [["owner",owner],["challenger",challenger],["expert",expert]]){assert.match(text,/当前 lease\/1/);assert.match(text,/不自行开单、拆包、派发、推进或重建审查团队/);assert.match(text,/仅 junior 只读、不得继续委托/);assert.match(text,/正式结果只用 deliver\/review/);assert.match(text,/Lead 问询/);assert.match(text,/禁止越界/);assert.equal(lockedWorkflowContract(role),text)}
 assert.match(owner,/争议先停依赖/);assert.match(owner,/deliver --outcome blocked/);assert.match(owner,/原样重列/);assert.match(challenger,/非作者 Challenger/);assert.match(challenger,/review --recommendation/);assert.match(expert,/review --verdict/);assert.match(expert,/escalate-to-user/);assert.throws(()=>lockedWorkflowContract("lead"),TypeError)
})

test("用户公共层优先于包内默认，项目追加在基线层之后；缺省回退与禁用手法符合约定", async (t) => {
  const pkg = await makeRoot(t)
  const user = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 包内规范")
  await writePackageRule(pkg, "common/fallback.md", "## 建议\n\n- 包内回退条目")
  await writePackageRule(pkg, "owner/README.md", "## 规范\n\n- 包内角色规范\n\n## 红线\n\n- 包内角色红线")
  await writeAt(user, "common/index.md", "## 规范\n\n- 用户改写规范")
  await writeAt(user, "owner/README.md", "## 红线\n\n- 用户改写红线")
  await writeProjectRule(project, "common/index.md", "## 规范\n\n- 项目追加规范")
  const rules = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, userRulesRoot: user, teamScenes: ["design"] })
  assert.deepEqual(pairs(rules), ["role:owner/README.md", "common:common/fallback.md", "common:common/index.md"])
  assert.deepEqual(rules[0].sections, { 规范: "", 红线: "- 用户改写红线", 建议: "" }, "用户版本整份取代包内默认")
  assert.equal(rules[1].sections.建议, "- 包内回退条目", "用户层没有的文件回退包内默认")
  assert.equal(rules[2].sections.规范, "- 用户改写规范\n\n- 项目追加规范", "项目追加在基线层之后")

  // 用户把文件清空 = 整份覆盖为空（用户层允许删减默认条目），包内默认不再注入
  await writeAt(user, "common/blank.md", "")
  await writePackageRule(pkg, "common/blank.md", "## 规范\n\n- 包内会被用户清空覆盖")
  const cleared = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, userRulesRoot: user, teamScenes: ["design"] })
  assert.ok(!cleared.some((rule) => rule.name === "common/blank.md"), "用户清空的文件整条不注入")
  await writeProjectRule(project, "common/blank.md", "## 建议\n\n- 空基线仍可项目追加")
  const clearedWithProject = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, userRulesRoot: user, teamScenes: ["design"] })
  assert.deepEqual(clearedWithProject.find(rule => rule.name === "common/blank.md").sections, { 规范: "", 红线: "", 建议: "- 空基线仍可项目追加" })

  // null / 空串禁用用户公共层：回到包内默认 + 项目追加
  for (const disabled of [null, ""]) {
    const withoutUser = await resolveMemberRules({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, userRulesRoot: disabled, teamScenes: ["design"] })
    assert.equal(withoutUser.find((rule) => rule.name === "common/index.md").sections.规范, "- 包内规范\n\n- 项目追加规范", "禁用手法：" + JSON.stringify(disabled))
  }

  // 传入上层根（其下有 team-work/rules）时取该子目录；传入规则根本身时原样使用
  const upper = await makeRoot(t)
  await writePackageRule(upper, "owner/README.md", "## 规范\n\n- 上层根形态读取")
  const fromUpper = await resolveMember({ role: "owner", teamScene: "design", packageRoot: pkg, userRulesRoot: upper, teamScenes: ["design"] })
  assert.equal(fromUpper[0].sections.规范, "- 上层根形态读取")
  const fromSuffix = await resolveMember({ role: "owner", teamScene: "design", packageRoot: pkg, userRulesRoot: path.join(upper, "team-work", "rules"), teamScenes: ["design"] })
  assert.equal(fromSuffix[0].sections.规范, "- 上层根形态读取")
})

test("三层目录扫描取并集，忽略 *.default.md 与 *.new.md 旁路副本", async (t) => {
  const pkg = await makeRoot(t)
  const user = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 包内通用")
  await writePackageRule(pkg, "common/design.md", "## 规范\n\n- 场景公共")
  await writePackageRule(pkg, "owner/README.md", "## 规范\n\n- 包内角色")
  await writePackageRule(pkg, "owner/README.default.md", "## 规范\n\n- 包内角色旁路副本")
  await writePackageRule(pkg, "common/zzz.new.md", "## 规范\n\n- 包内通用新版旁路")
  await writeAt(user, "owner/design/notes.md", "## 建议\n\n- 用户新增角色场景条目")
  await writeAt(user, "common/index.default.md", "## 规范\n\n- 用户旁路默认副本")
  await writeAt(user, "common/design.default.md", "## 规范\n\n- 用户场景旁路副本")
  await writeProjectRule(project, "owner/design/project-notes.md", "## 建议\n\n- 项目新增角色场景条目")
  await writeProjectRule(project, "common/index.default.md", "## 规范\n\n- 项目旁路不注入")
  await writeProjectRule(project, "owner/README.new.md", "## 规范\n\n- 项目新版参考不注入")
  const rules = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, userRulesRoot: user, teamScenes: ["design"] })
  assert.deepEqual(pairs(rules), [
    "role:owner/README.md",
    "role-scene:owner/design/notes.md",
    "role-scene:owner/design/project-notes.md",
    "scene:common/design.md",
    "common:common/index.md",
  ])
  for (const rule of rules) assert.ok(!rule.name.includes(".default") && !rule.name.includes(".new"), "旁路副本不注入：" + rule.name)
})

test("用户公共层读失败警告并回退包内默认；项目层读失败警告并跳过追加；包内层静默", async (t) => {
  const pkg = await makeRoot(t)
  const user = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "common/index.md", "## 规范\n\n- 包内默认")
  // 用户层同名条目损坏（目录占位）→ 警告一次并回退包内默认
  await mkdir(path.join(user, "common", "index.md"), { recursive: true })
  const userWarns = []
  mock.method(console, "warn", (...args) => userWarns.push(args.join(" ")))
  const fallback = await resolveMember({ role: "owner", teamScene: "design", userRulesRoot: user, packageRoot: pkg, teamScenes: ["design"] })
  assert.equal(userWarns.length, 1, "用户层读失败恰好一次警告：" + userWarns.join(" | "))
  assert.match(userWarns[0], /读取失败/)
  assert.match(userWarns[0], /已回退包内默认/)
  assert.equal(fallback[0].sections.规范, "- 包内默认")

  // 项目层追加损坏 → 警告一次并跳过追加，基线层完整
  await mkdir(path.join(project, ".team-work", "rules", "common", "index.md"), { recursive: true })
  const projectWarns = []
  mock.method(console, "warn", (...args) => projectWarns.push(args.join(" ")))
  const appended = await resolveMember({ role: "owner", teamScene: "design", projectRoot: project, packageRoot: pkg, teamScenes: ["design"] })
  assert.equal(projectWarns.length, 1, "项目层读失败恰好一次警告：" + projectWarns.join(" | "))
  assert.match(projectWarns[0], /已跳过该条项目追加/)
  assert.equal(appended[0].sections.规范, "- 包内默认")

  // 包内层损坏：静默跳过，不告警
  const brokenPkg = await makeRoot(t)
  await mkdir(path.join(brokenPkg, "team-work", "rules", "common", "broken.md"), { recursive: true })
  const silent = []
  mock.method(console, "warn", (...args) => silent.push(args.join(" ")))
  assert.deepEqual(await resolveMember({ role: "owner", teamScene: "design", packageRoot: brokenPkg, teamScenes: ["design"] }), [])
  assert.deepEqual(silent, [])
})

test("userRulesRoot 缺省读取 ~/.team-work/rules（用 HOME 夹具验证，不触碰真实主目录）", async (t) => {
  const fakeHome = await makeRoot(t)
  await writeAt(fakeHome, ".team-work/rules/owner/README.md", "## 规范\n\n- 主目录用户规则")
  const pkg = await makeRoot(t)
  const saved = process.env.HOME
  process.env.HOME = fakeHome
  try {
    const rules = await resolveMemberRules({ role: "owner", teamScene: "design", packageRoot: pkg, teamScenes: ["design"] })
    assert.deepEqual(pairs(rules), ["role:owner/README.md"])
    assert.equal(rules[0].sections.规范, "- 主目录用户规则")
  } finally {
    if (saved === undefined) delete process.env.HOME
    else process.env.HOME = saved
  }
})

test("Lead 通道同样走三层：用户公共层优先、项目追加、旁路副本忽略", async (t) => {
  const pkg = await makeRoot(t)
  const user = await makeRoot(t)
  const project = await makeRoot(t)
  await writePackageRule(pkg, "lead/dispatch/index.md", "包内派发规则")
  await writePackageRule(pkg, "lead/dispatch/extra.md", "包内派发补充")
  await writeAt(user, "lead/dispatch/index.md", "用户改写派发规则")
  await writeAt(user, "lead/dispatch/index.new.md", "旁路新版副本")
  await writeProjectRule(project, "lead/dispatch/index.md", "项目派发追加")
  await writeProjectRule(project, "lead/dispatch/index.default.md", "项目旁路副本不注入")
  const lead = await resolveLead({ kind: "dispatch", projectRoot: project, packageRoot: pkg, userRulesRoot: user })
  assert.deepEqual(pairs(lead), ["lead:lead/dispatch/extra.md", "lead:lead/dispatch/index.md"])
  assert.equal(lead[1].text, "用户改写派发规则\n\n项目派发追加")
  assert.ok(!lead.some((rule) => rule.name.includes(".default") || rule.name.includes(".new")), "旁路副本不注入")
})

test("明晰提取器随模块迁入：只取唯一必读标记正文，缺资源时诊断可见", async (t) => {
  const pkg = await makeRoot(t)
  const publicFile = path.join(pkg, "skills", "clarity-guidance", "output-standard.md")
  await mkdir(path.dirname(publicFile), { recursive: true })
  await writeFile(publicFile, "详细前言\n<!-- clarity:required:begin -->\n公共必读正文\n<!-- clarity:required:end -->\n不应自动带入的详细示例", "utf8")
  assert.equal(requiredClarityText(await readFile(publicFile, "utf8")).trim(), "公共必读正文")
  assert.throws(() => requiredClarityText("缺少必读标记"), /必读标记须唯一配对、顺序正确且正文非空/)
  const reader = createClarityGuidanceReader({ packageRoot: pkg })
  const publicSection = await reader()
  assert.match(publicSection, /## clarity 公共必读/)
  assert.match(publicSection, /公共必读正文/)
  assert.ok(publicSection.includes(publicFile), "诊断路径指向真实文件")
  assert.doesNotMatch(publicSection, /详细前言|不应自动带入的详细示例/, "只取唯一必读标记内的正文")
  assert.match(await reader({ review: true }), /clarity 规则未带入.*review-rules\.md/s, "审阅资源缺失时诊断可见")
})

test("包内时点短规则及同源审阅短节选满足字符预算，坏标记不给假规则", async () => {
  for (const [kind, max] of [["dispatch", 120], ["progress", 180], ["decision", 200]]) {
    const [rule] = await resolveLead({ kind })
    const text = kind === "decision" ? splitDecisionRules(rule.text).review : rule.text
    assert.ok(text && [...text].length <= max, kind + " 原审阅/普通时点正文超出约定长度")
    if (kind === "decision") {
      const { review, confirmation } = splitDecisionRules(rule.text)
      assert.match(confirmation,/本次决定|事实/)
      assert.match(confirmation, /原序号/)
      assert.doesNotMatch(review, /planChanges|factsVersion|missing/, "原人工审阅段不混入确认卡排版指引")
      assert.doesNotMatch(confirmation, /先说现在要决定什么、推荐哪项/, "新确认规则不套用代为推荐")
    }
  }
  const source = await readFile(new URL("../skills/clarity-review/references/review-rules.md", import.meta.url), "utf8")
  const body = shortReviewClarityText(source)
  assert.ok([...body].length <= 160)
  assert.match(body, /关键阻碍和未验证项/)
  assert.doesNotMatch(requiredClarityText(source), /先核准本次审阅/, "不改独立审阅原有必读段")
  const start = "<!-- clarity:review-short:begin -->", end = "<!-- clarity:review-short:end -->"
  for (const invalid of ["", end + "倒置" + start, start + " \n " + end, start + "重复" + end + end, start + "文".repeat(161) + end]) {
    const reads = []
    const reader = createClarityGuidanceReader({ read: async (file) => { reads.push(file); return invalid } })
    const result = await reader({ shortReview: true })
    assert.match(result, /审阅短节选未带入/)
    assert.doesNotMatch(result, /## clarity|公共必读/)
    assert.deepEqual(reads.map((file) => path.basename(file)), ["review-rules.md"])
  }
})

test("场景规则内容：设计、审查、实施与测试各自按约定交付分流范围外发现", async () => {
  const expectations = {
    design: /改什么与不改什么.*范围.*建议.*不自动/,
    "design-review": /约定需求.*不按理想系统/,
    "code-review": /历史问题.*范围外发现/,
    implementation: /更好实现.*不.*重构.*历史功能/,
    test: /约定需求.*风险.*独立的历史问题.*产品能力/s,
  }
  for (const [scene, expectation] of Object.entries(expectations)) {
    const projectRoot = await makeProject({ workflow: SCENE_WORKFLOW, policy: SCENE_POLICY })
    const call = autoCaller(projectRoot)
    await resetUserRules()
    await openTask(projectRoot, "scene-t", { objective: "完成约定交付", entry: scene })
    const owner = (await call(["dispatch-plan", "--task", "scene-t", "--fixture-plan", "RESULT.md:doc", "--json"])).waves[0]
    assert.match(owner.prompt, expectation, scene + " 的场景规则随派单到达")
    for (const other of SCENES.filter((name) => name !== scene && expectations[name])) {
      assert.doesNotMatch(owner.prompt, expectations[other], scene + " 派单不得串入 " + other + " 的场景规则")
    }
  }
})

test("clarity 同源短段：按需读取、操作内共享，下一操作更新且不加载详细正文", async () => {
  const root = await makeProject()
  const publicFile = path.join(root, "skills/clarity-guidance/output-standard.md")
  const reviewFile = path.join(root, "skills/clarity-review/references/review-rules.md")
  for (const file of [publicFile, reviewFile]) await mkdir(path.dirname(file), { recursive: true })
  const resource = (body) => "详细前言\n<!-- clarity:required:begin -->\n" + body + "\n<!-- clarity:required:end -->\n不应自动带入的详细示例"
  await writeFile(publicFile, resource("公共第一版"))
  await writeFile(reviewFile, resource("专项第一版"))
  const reads = []
  const read = async (file, encoding) => { reads.push(file); return readFile(file, encoding) }
  const get = createClarityGuidanceReader({ packageRoot: root, read })
  const shared = await Promise.all([get(), get(), get({ review: true })])
  assert.equal(reads.filter((p) => p === publicFile).length, 1)
  assert.equal(reads.filter((p) => p === reviewFile).length, 1)
  assert.ok(shared[0].includes("\n公共第一版\n"), "原文不改写、不截断")
  assert.ok(shared[0].includes(publicFile), "完整规范准确路径可见")
  assert.doesNotMatch(shared[0], /专项第一版|详细前言|不应自动带入/)
  assert.match(shared[2], /专项第一版/)
  await writeFile(publicFile, resource("公共第二版"))
  assert.match(await get(), /公共第一版/, "一次操作内保持同源快照")
  const next = createClarityGuidanceReader({ packageRoot: root, read })
  assert.match(await next(), /公共第二版/, "下次操作不沿用缓存")
  assert.equal(reads.filter((p) => p === reviewFile).length, 1, "仅公共时不读专项")
})

test("clarity 坏资源可见恢复：缺文件、目录、重复/倒置/空标记均不伪造备用规则", async () => {
  const root = await makeProject()
  const source = path.join(root, "skills/clarity-guidance/output-standard.md")
  await mkdir(path.dirname(source), { recursive: true })
  const check = async () => {
    const result = await createClarityGuidanceReader({ packageRoot: root })()
    assert.match(result, /规则未带入.*恢复：/s)
    assert.ok(result.includes(source))
    assert.doesNotMatch(result, /## clarity 公共必读/)
  }
  await check()
  for (const text of ["缺少标记", "<!-- clarity:required:end -->正文<!-- clarity:required:begin -->", "<!-- clarity:required:begin --> <!-- clarity:required:end -->", "<!-- clarity:required:begin -->正文<!-- clarity:required:end --><!-- clarity:required:begin -->"]) {
    await writeFile(source, text); await check()
  }
  await rm(source)
  await mkdir(source)
  await check()
  const result = await createClarityGuidanceReader({ packageRoot: root, read: async () => { const error = new Error("拒绝读取"); error.code = "EACCES"; throw error } })()
  assert.match(result, /EACCES/)
})
