// cli.mjs — tw CLI：v3 工具契约的参考实现（§4）
// 卡片输出为 JSON（Lead 在 DSH 里用 bash 调用并解析）；拒绝输出带修复指引（P2）。
import { resolveIssuedChoice, assertIssuedChoices, choiceSelection, choiceMatches, isRework, superseded } from "./domain/decision-choice.mjs"
import { clauseText, clauseDisplay, clauseList, clauseInputList, clauseField, listsOf, requestedLists, prepareClauses, applyClauseValues, expandClauseClaim, bindRouteClauses, successorField } from "./domain/clauses.mjs"
import { simpleObservation, checkRefIdentity, isCheckId } from "./domain/check-observations.mjs"
import { frozenCheckCatalog } from "./domain/evidence.mjs"
import { INTAKE_VERSION, REF_VERSION, protectedIntake, refFormat, requireWritableFormat } from "./domain/task-format.mjs"
import { randomBytes, createHash } from "node:crypto"
import { accessSync, constants } from "node:fs"
import { readFile, rm, mkdir, access, lstat, realpath, mkdtemp, readdir } from "node:fs/promises"
import fsPromises from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { initTask, loadTask, loadDefinitions, taskExists, taskRoot, archiveRoot, controlRoot, atomicJson, atomicWrite, withOwnerLock, withTaskWrite, restorePause, validName, readJson, rebuildArtifacts, dispatchLockPath, deterministicSessionId, parseJournal, inspectTaskProtocol, readTaskHistory, readFormat2History } from "./store.mjs"
import { globalEpoch, packageGrantPreviewValue, packageChanges, checkPackageChanges, recoveryBinding, refreshBinding, bindingCurrent, cardConflict, withReplacement } from "./domain/resource-edits.mjs"
import { PROTOCOL, projectKeys, authorize, itemScopeKey, actorRef, stageResource, confirmationSeal, taskInstanceOf, packageLives, fileResource, resourceRef } from "./domain/keyseal.mjs"
import { invocation, boundActor, mappedReportActor, observeOperation, observeWriteAttempt, observeWriteApplied, nativeInvocation, controlledDispatch } from "./domain/caller-context.mjs"
import { validateScopeChanges,proposeScopeChanges,scopeChangeClaim,scopeChangesRetained,activeScopeChanges } from "./domain/check-scope.mjs"
import { stageProjection, stageInputs, reportEvidence, reviewRequirements, evidenceFiles, planFailureActions, contractRequirements } from "./domain/evidence.mjs"
import { assertDistinctResources, inspectWritableIdentity, readStableArtifactBytes, writableIdentityOverlap } from "./persistence/file-artifact-repository.mjs"
import { normalizeAccess, validateAccessRequest, permissionClaimRows, currentPermissionClaims, resolveAccessSelections, matchPermissionClaims, expandAccess, effectiveAccessSpec, grantEffects, grantEvents, materialReplacement, restoreTarget, signingScope, authorityView, requireAuthorized, keyUseEvents, authorizeDispatch, advanceOperation, human, lead, validateSuccessors, successorActivation, successorGrantEvents } from "./domain/access.mjs"
import { validateRouteRequests, routeProjection, resolveTransition, routeChoiceProblem, routeSelectionClaim } from "./domain/transition.mjs"
import { commitRecipe } from "./persistence/commit-recipe.mjs"
import { previewLease,previewToken,confirmPreview,newOperationId,operationActor,restoreTargetState,diskFacts,replaceRestoredFile,archiveDestinationState,archiveParentMatches } from "./recovery-operations.mjs"
import { syncDirectory } from "./persistence/transactions.mjs"
import { deriveTask, currentStageOf, stageEntrySeqOf, pendingDecisionsOf, duplicateIssuedIds, cardOf, INTAKE_GATE, ROLE_KEYS, sameValue, recordObject, canonicalModelRef, acceptedIntakeFor, effectiveIntakeIssued, modelRollbackChange, preparedIntentSource, latestConfirmedIntake, confirmedIntakeHistory, executionContractOf, staleExecutionCards, technicalCardState, authorizedEffectiveIntent, requiredRolesForTask, inspectRoleReadiness, hasConfirmationFacts, isConfirmationKind, confirmationProblem, freezeConfirmationFacts, refreshFingerprint } from "./derive.mjs"
import { gateCheck, artifactsFingerprint, artifactFingerprints, reviewChainFingerprint, humanDecisionFresh, baselineCommitFloor, latestRouteDecision } from "./gate.mjs"
import { scenePolicy, projectRounds, inflightBatch, supersededKeys, abortedKeys, releasedKeys, normalizedComparableScope, sessionKeysFor, waveGroups, waveIdOf, deliverBaselines, reportOrderComparator, effectiveBlockedSet, isPackagePlanEvent, currentReviewEvidence } from "./waves.mjs"
import { ValidationCollector,validateDeliveryPayload,validateReviewPayload,validateScopeEvidence } from "./report-validation.mjs"
import { registerDelivery, registerReview, verifyArtifactBytes } from "./intake.mjs"
import { lockedWorkflowContract, resolveMemberRules, composeMemberRules, resolveLeadRules, createClarityGuidanceReader, requiredClarityText, splitDecisionRules, CONFIRMATION_FACTS_HINT } from "./rules.mjs"
import { TIERS, resolveTiers, computeModelHint, normalizeModelRef, modelRefFromHint, modelRefsEqual } from "./dsh-map.mjs"
import { digestValue, digestBytes, BYTES_DIGEST_ALGORITHM } from "./domain/digests.mjs"
import { comparableWritablePath, normalizeProjectPath, writableMatch, writablePathsOverlap, writableIncludes, validWritableSpec } from "./domain/writable.mjs"
import { parseCommand } from "./help/parse.mjs"
import { prepareOwnerScope, ownerScopeForDispatch, ownerScopeState, materialScope, baselineRef, encodeRange, validRange } from "./domain/owner-scope.mjs"
import { COMMAND_SPECS, FORM_RECOMMENDATION, parseWritableEntry, needsExplicitDecisionId } from "./help/contract.mjs"
import { getHelp } from "./help/index.mjs"
import { renderFailure, shortLiteral, attachReceipt } from "./help/errors.mjs"
import { project, publicJson, visibleDecisionCards, memberEvidenceView, acceptanceReportFacts } from "./shell/public-view.mjs"
import { renderMemberActionHint } from "./help/member-hints.mjs"
export { KNOWN_COMMANDS } from "./help/contract.mjs"
export { classifyHelpQuery, isStrictReadOnlyHelpArgs } from "./help/parse.mjs"
import { newSemantics, validateReplace, REPLACE_FIELDS, intakeSnapshot as contractSnapshot, intakeBusinessFields, intakeFieldChanges, intentObligations, latestPreparationFor, directObligations, executionProjection, stageWritable, normalizePackageDefinition } from "./domain/intent-contract.mjs"

function parseJsonArg(value, label) {
  if (value === undefined || value === null || value === "") return undefined
  try {
    return JSON.parse(value)
  } catch {
    throw fail("USAGE", label + " 不是合法 JSON（长度 " + String(value).length + " 字符）", { issues: [{ flag: label, rule: "json-syntax" }] })
  }
}

// JSON.parse 已核语法，但会吞掉重复对象键。只核新整槽接口的对象与路径上
// amend/replace 成员，避免收紧其他历史 JSON 参数；按完整字符串 token 解码键，字面值不参与。
function rejectDuplicateReplaceKeys(text, memberPath = []) {
  const stack = []
  let lastString, duplicated = null, hasReplace = memberPath.length === 0
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]:]/g)) {
    if (token[0] === '"') {
      lastString = token
    } else if (token === "{" || token === "[") {
      const parent = stack.at(-1)
      const level = !parent ? 0 : parent.object && parent.level >= 0 && parent.level < memberPath.length && parent.key === memberPath[parent.level] ? parent.level + 1 : -1
      stack.push({ object: token === "{", level, keys: new Set() })
    } else if (token === "}" || token === "]") {
      stack.pop()
    } else if (token === ":") {
      // 已通过 JSON.parse；冒号前最近的字符串必为该对象成员名。
      const frame = stack.at(-1), key = JSON.parse(lastString)
      frame.key = key
      if (frame.level < 0 || (frame.level !== memberPath.length && key !== memberPath[frame.level])) continue
      if (frame.level === memberPath.length - 1) hasReplace = true
      if (frame.keys.has(key)) duplicated ??= [...memberPath.slice(0, frame.level), key].join(".")
      frame.keys.add(key)
    }
  }
  // 即使第二个 amend 覆盖并隐藏了第一个 replace，也必须拒绝冲突写入。
  if (hasReplace && duplicated !== null) throw fail("USAGE", "整槽 JSON 成员 " + shortLiteral(duplicated) + " 重复；每个槽及其包裹字段只能出现一次，请合并后重试。", { issues: [{ flag: "--replace", rule: "replace-duplicate" }] })
}

function memberSubmission(parsed){
  const args=parsed.values??{},flags=parsed.flags??{},submissionIssues=[...(parsed.issues??[])],repeated=k=>Array.isArray(args[k])?args[k]:[]
  const json=(k,fallback)=>{if(args[k]===undefined)return fallback;try{return typeof args[k]==='string'?JSON.parse(args[k]):args[k]}catch{return fallback}}
  if(parsed.command==='deliver'){
    const paths=args.path??json('paths-json',undefined)??repeated('paths').flatMap(v=>v.split(',')).map(v=>v.trim())
    const checks=flags['no-checks']?[]:json('checks',undefined)??[['pass',repeated('pass-check')],['fail',repeated('fail-check')],['not-run',repeated('not-run-check')]].flatMap(([result,names])=>names.map(name=>INTAKE_VERSION===REF_VERSION?simpleObservation(name,result):{name,result}))
    return {payload:{outcome:args.outcome,summary:args.summary,paths,checks,checkScopeEvidence:json('check-scope-evidence',undefined),unresolved:json('unresolved',[])},submissionIssues}
  }
  return {payload:{summary:args.summary??(args.technical?'技术结论：'+args.technical+'；形态：'+(args.form??(args.technical==='accept'?'ready':'未指定'))+'；依据：'+(args.because??'')+'；建议：'+(args.next??''):undefined),recommendation:args.technical?FORM_RECOMMENDATION[args.form??(args.technical==='accept'?'ready':'')]:args.recommendation,findings:json('findings',[]),checkScopeEvidence:json('check-scope-evidence',undefined),verdict:args.technical!==undefined?{outcome:args.technical,rationale:args.because,confidence:args.confidence,recommendedAction:args.next,...(args.risk?{risks:args.risk}:{})}:json('verdict',undefined)},submissionIssues}
}
function localMemberProblems(parsed,error){
 const {payload,submissionIssues}=memberSubmission(parsed),collector=new ValidationCollector(submissionIssues)
 if(parsed.command==='deliver'){const checked=validateDeliveryPayload({payload,collector});validateScopeEvidence(payload.checkScopeEvidence,null,{collector,owner:true,checks:checked.checks})}else{validateReviewPayload({payload,collector});validateScopeEvidence(payload.checkScopeEvidence,null,{collector})}
 if(error)collector.from(error,'dispatch-key','key')
 return collector
}
async function cmdDeliver({projectRoot,name,key,payload,submissionIssues}){const {workflow,policy}=await loadDefinitions(projectRoot),task=await loadTask(projectRoot,name,{workflow,policy});return registerDelivery({projectRoot,task,dispatchKey:key,payload,submissionIssues})}
async function cmdReview({projectRoot,name,key,payload,submissionIssues}){const {workflow,policy}=await loadDefinitions(projectRoot),task=await loadTask(projectRoot,name,{workflow,policy,ignorePackages:true});return registerReview({projectRoot,task,dispatchKey:key,payload,submissionIssues})}



function fail(code, message, context = {}) {
  return Object.assign(new Error(message), { code,effect:"not-applied", ...context })
}

// 只在命中实际动作时读取对应的简短规则；意图和机械卡不触碰规则源。
async function presentationText({ kind, projectRoot, userRulesRoot, packageRoot, review = false, confirmation = false }) {
  const rules = await resolveLeadRules({
    kind,
    projectRoot,
    ...(userRulesRoot !== undefined ? { userRulesRoot } : {}),
    ...(packageRoot !== undefined ? { packageRoot } : {}),
  }).catch(() => [])
  const text = rules.map((rule) => rule.text.trim()).filter(Boolean).join("\n\n")
  if (kind !== "decision") return text
  const sections = splitDecisionRules(text)
  const parts = []
  if (review) parts.push(...(confirmation ? ["仅适用于人工审阅卡："] : []), sections.review, await createClarityGuidanceReader(packageRoot !== undefined ? { packageRoot } : {})({ shortReview: true }))
  if (confirmation) parts.push("仅适用于结构化意图、刷新及恢复确认卡：", CONFIRMATION_FACTS_HINT, sections.confirmation)
  return parts.filter(Boolean).join("\n\n")
}

function decisionKind(card) {
  if (card.kind) return card.kind
  if (card.intakeFingerprint || card.choices?.some((choice) => choice.grant === "accept-intake")) return "intent"
  if (card.gateId && !card.choices?.some((choice) => ["rework-rerun", "rework-unfixed", "accept-as-is"].includes(choice.grant))) return "human-gate"
  return null
}

function reviewPresentationCard(card) {
  const kind = decisionKind(card)
  return !card.stale && (kind === "technical-review" || kind === "human-gate" && (["design-approval", "final-acceptance"].includes(card.gateId) || card.gateId?.startsWith("scoped-final-")))
}


// 阶段工作摘要（P4：从 reports/artifacts 自有事实推导，给 Lead 现成的人话素材，
// 不让 Lead 翻任务目录）：各包 Owner 交付一句话 + 产出物 + Challenger 评审结论
// + （core 场景）Expert 裁决。多包按包归组（reports 按 journal 提交序排列，后写覆盖即最新）。
function stageProgress(task, stageId) {
  const stageReports = task.reports.filter((r) => r.stage === stageId)
  const owners = new Map()
  for (const r of stageReports) {
    if (r.role !== "owner" || r.kind !== "deliver" || r.payload?.outcome === "blocked") continue
    owners.set(r.package ?? "", r)
  }
  const lines = []
  for (const [pkg, r] of owners) {
    const paths = Array.isArray(r.payload?.paths) ? r.payload.paths : []
    lines.push((pkg ? "包「" + pkg + "」" : "本阶段工作") + "：" + String(r.payload?.summary ?? "") + (paths.length ? "（产出：" + paths.join("、") + "）" : ""))
  }
  const visible = currentReviewEvidence({ reports: stageReports, journal: task.journal, stage: stageId, stageEntrySeq: stageEntrySeqOf(task.journal), executionFloor: executionContractOf(task).executionFloor })
  const challenger = newSemantics(task.intent) ? visible.challenger : stageReports.filter((r) => r.role === "challenger").at(-1)
  if (challenger?.payload) {
    const findings = Array.isArray(challenger.payload.findings) ? challenger.payload.findings.length : 0
    lines.push("独立评审：" + String(challenger.payload.summary ?? "") + "（结论 " + challenger.payload.recommendation + (findings ? "，提出 " + findings + " 条意见" : "") + "）")
  }
  const expert = newSemantics(task.intent) ? visible.expert : stageReports.filter((r) => r.role === "expert").at(-1)
  if (expert?.payload?.verdict) {
    lines.push("技术裁决：" + String(expert.payload.verdict.rationale ?? "") + "（结论 " + expert.payload.verdict.outcome + "）")
  }
  const items = (task.artifacts?.items ?? []).filter((it) => it.stage === stageId)
  if (items.length) lines.push("已登记产出物：" + items.map((it) => it.path).join("、"))
  return lines.join("\n")
}

// 复核修复：判定与写入必须同锁。appendEventsUnlocked 供已持锁的临界区使用。
async function appendEventsUnlocked(task,events,afterCommit=null){
  // 本次批次的规划与核权使用相同的锁内事实；共享次数依实际操作顺序保留，不先落盘部分效果。
  const batch=[],view={...task,journal:[...task.journal]}
  const stage=(e)=>{batch.push(e);view.journal.push({...e,seq:view.journal.length+1})}
  for(const original of events){
    let event=original
    if(refFormat(view.journal)&&event.type==='decision-issued')assertIssuedChoices(event.detail)
    if(event.type==='decided'&&refFormat(view.journal)){
      const card=view.journal.find(e=>e.type==='decision-issued'&&e.detail.decisionId===event.detail.decisionId)?.detail
      if(event.detail.disposition!=='superseded'){event.detail.issuedDigest=digestValue(card);event.detail.submittedBy??=boundActor(view)??actorRef(taskInstanceOf(view),'Lead','terminal-reported','caller-reported')}
      resolveIssuedChoice(card,event.detail)
    }
    if(event.type==='dispatched'){
      const base=deliverBaselines({journal:view.journal,reports:view.reports.filter(r=>r.stage===event.detail.stage)}).get(event.detail.package??null)?.report
      const result=authorizeDispatch(view,{...event.detail,baseVersion:baselineRef(base)})
      event={type:'dispatched',detail:result.detail}
      stage(event);for(const auth of result.events)stage(auth)
      continue
    }
    const previousContract=event.type==='intent-authorized'||event.type==='decided'&&event.detail?.grant==='accept-intake'?latestConfirmedIntake(view)?.snapshot:null
    if(previousContract){
      const next=event.detail.snapshot??event.detail.intakeSnapshot,newChanges=(next.intent.checkScopeChanges??[]).filter(change=>!view.journal.some(e=>e.type==='check-scope-changed'&&sameValue(e.detail.change,change)))
      if(newChanges.length)validateScopeChanges(newChanges,stageProjection(view),previousContract,next)
    }
    stage(event)
    if(event.type==="stage-advanced"&&event.detail.activation){const a=event.detail.activation;view.packages=a.packages;for(const grant of successorGrantEvents(view,a))stage(grant)}
    if(event.type==='intent-authorized'||event.type==='decided'&&event.detail?.grant==='accept-intake'){
      const snapshot=event.detail.snapshot??event.detail.intakeSnapshot
      if(!snapshot||event.detail.recoveryAuthorization)continue
      const source=event.type==='decided'?{kind:'humanChoice',choiceRef:event.detail.decisionId,selection:{decisionId:event.detail.decisionId,n:event.detail.choiceN,grant:event.detail.grant},submittedBy:event.detail.submittedBy}:{kind:'caller-reported',sources:event.detail.sources}
      const edits=intakeFieldChanges(previousContract??null,snapshot),changes=[],scopes={}
      for(const change of edits){const resource=stageResource(view,"contract",[change.field]);changes.push(resource);scopes[itemScopeKey("changeContract",resource)]={before:change.from??null,after:change.to??null}}
      const authorized=requireAuthorized(view,{kind:"changeContract",actor:human(view),humanChoice:source,changes,scopes})
      event.detail.authorizedEffects=authorized.requested
      for(const grant of grantEvents(view,expandAccess(view,snapshot),source,effectiveAccessSpec(view,snapshot)))stage(grant)
      for(const change of snapshot.intent.checkScopeChanges??[])if(!view.journal.some(e=>e.type==="check-scope-changed"&&sameValue(e.detail.change,change)))stage({type:"check-scope-changed",detail:{...change,change,changeId:"scope-"+randomBytes(8).toString("hex"),source}})
    }
  }
  const result=await commitRecipe(task,batch)
  if(afterCommit)await afterCommit()
  return result.journal.at(-1).seq
}

async function appendEvents(task, events) {
  return withTaskWrite(task, () => appendEventsUnlocked(task, events))
}

// 返工/回应语境：结构化意见按评审覆盖范围投影，旧报告仍按 package 归属兼容。
function reworkContext(task, stageId, pkg = null) {
  const stageReports = task.reports.filter((r) => r.stage === stageId)
  const evidence = currentReviewEvidence({ reports: stageReports, journal: task.journal, stage: stageId, stageEntrySeq: stageEntrySeqOf(task.journal), executionFloor: executionContractOf(task).executionFloor })
  const { challenger, expert } = evidence
  const humanRework = task.decisions.filter(isRework).at(-1)
  const forPkg = (review) => (review?.payload?.findings ?? []).filter((f) => {
    if (f.scope?.kind === 'packages' && Array.isArray(f.scope.ids)) return f.scope.ids.includes(pkg)
    if (f.scope?.kind === 'all-covered') {
      // 已有覆盖快照时，整组指当次被审包而非将来新加入的包；旧报告缺快照则保留原兼容口径。
      return !Array.isArray(review.reviewedPackages) || review.reviewedPackages.some((p) => (p && typeof p === 'object' ? p.package ?? null : p ?? null) === pkg)
    }
    return pkg == null || f.package == null || f.package === pkg
  })
  const renderFindings = (findings) => findings.map((f) => {
    const scope = f.scope?.kind === 'packages' && Array.isArray(f.scope.ids) ? '（包 ' + f.scope.ids.join('、') + '）'
      : f.scope?.kind === 'all-covered' ? '（全部已评审包）' : f.package ? '（包 ' + f.package + '）' : ''
    return '- [' + f.severity + (f.disposition ? '/' + f.disposition : '') + ']' + scope + ' ' + f.statement
  }).join('\n')
  const sections = []
  if (challenger?.payload?.recommendation === 'rework' || challenger?.payload?.findings?.length) {
    const findings = renderFindings(forPkg(challenger))
    sections.push('### Challenger 意见（' + challenger.payload.recommendation + '）\n' + challenger.payload.summary + (findings ? '\n' + findings : ''))
  }
  if (expert?.payload?.verdict) {
    const v = expert.payload.verdict
    const findings = v.outcome === 'rework' ? renderFindings(forPkg(expert).filter((f) => f.disposition === 'must-fix')) : ''
    sections.push('### Expert 裁决（' + v.outcome + '）\n' + v.rationale + '\n建议：' + v.recommendedAction + (findings ? '\n' + findings : ''))
  }
  if (humanRework) sections.push('### 用户决定：返工\n' + (humanRework.note ?? '用户在人工门要求返工；结合上述意见修订交付。'))
  return sections.length ? '## 本轮返工/回应原因\n\n以下是意见和裁决上下文，不是全部必须修复的清单，返工不代表修法已获授权。分别核对缺陷是否真实、是否妨碍原目标、是否本轮必修、修法是否授权；以现成证据修正或反驳，非阻塞建议与范围外发现沿原分流。范围、必要性或修法授权有实质争议时，先暂停依赖修改，以 blocked 报告 Lead 并保留原有效制品，不先造新设施或耗一轮证明必须扩范围。Lead 应在下一次推进前用普通最终消息请用户确认方向，不为取卡继续派修补波；新增设施或机制替换须用户明确授权。\n\n' + sections.join('\n\n') : ''
}

// 派单 PATH 注入（Phase 1 过渡）：成员环境未必有 tw 于 PATH——解析本包 bin 绝对路径写入交付指令；
// Phase 3 插件把 tw 注册为 preset 层原生工具后本注入退役。
function twCommand() {
  if (process.env.TW_CMD) return process.env.TW_CMD
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "tw.mjs")
  try {
    accessSync(bin, constants.R_OK)
    return `node ${bin}`
  } catch {
    return "tw"
  }
}

// 评审/裁决被审制品清单（当前阶段登记产出物按包分组，单包列出当前阶段登记路径；P4：runtime 自有事实推导，排除作废波与 blocked 报告）
function NLART(task, stageId = null) {
  const targetStage = stageId ?? task.reports?.at(-1)?.stage
  const excluded = new Set([...supersededKeys(task.journal ?? []), ...abortedKeys(task.journal ?? [])])
  const validReportIds = new Set(
    (task.reports ?? [])
      .filter((r) => (!targetStage || r.stage === targetStage) && r.role === 'owner' && r.kind === 'deliver' && r.payload?.outcome !== 'blocked' && (!r.dispatchKey || !excluded.has(r.dispatchKey)))
      .map((r) => r.reportId)
  )
  const hasReports = (task.reports ?? []).some((r) => !targetStage || r.stage === targetStage)
  const items = (task.artifacts?.items ?? []).filter((it) => (!targetStage || it.stage === targetStage) && (!hasReports || !it.reportRef || validReportIds.has(it.reportRef)))
  // 路径:kind 条目解析与 parseWritableEntry 同口径（lastIndexOf 冒号，路径可含冒号）；目录条目覆盖其下路径
  const entryPathOf = (w) => { const s = String(w); const sep = s.lastIndexOf(':'); return sep === -1 ? s : s.slice(0, sep) }
  const lines = (task.packages ?? []).map((p) => {
    const paths = items.filter((it) => writableMatch((p.writable ?? []).map((w) => ({ path: entryPathOf(w) })), it.path)).map((it) => it.path)
    return '- 包 ' + p.id + '：' + (paths.join('、') || '（无登记产出物）')
  })
  return lines.length ? '\n' + lines.join('\n') : '（当前阶段登记产出物：' + (items.map((it) => it.path).join('、') || '无') + '）'
}

// 按 journal 提交序比较报告新旧：统一用 waves.reportOrderComparator（§2.2 单一口径，含 report-committed）。

// 评审/裁决上下文（P4：把本阶段已交付 Owner 摘要与 Challenger 评审结论内嵌到 review/verdict 派单，
// 避免单包 Challenger 缺被审路径或 Expert 因看不到 Challenger 结论而向 Lead 反问分歧）
function reviewVerdictContext(task, stageId, wave) {
  if (wave.kind !== 'review' && wave.kind !== 'verdict') return ''
  const excluded = new Set([...supersededKeys(task.journal ?? []), ...abortedKeys(task.journal ?? [])])
  const later = reportOrderComparator(task.journal ?? [])
  const activePkgSet = Array.isArray(task.packages) && task.packages.length ? new Set(task.packages.map((p) => p.id)) : null
  const stageReports = (task.reports ?? []).filter((r) => r.stage === stageId && (!r.dispatchKey || !excluded.has(r.dispatchKey)))
  const owners = new Map()
  for (const r of stageReports) {
    if (r.role !== 'owner' || r.kind !== 'deliver' || r.payload?.outcome === 'blocked') continue
    if (activePkgSet && !activePkgSet.has(r.package)) continue
    const key = r.package ?? ''
    const prev = owners.get(key)
    if (!prev || later(r, prev) > 0) owners.set(key, r)
  }
  const ownerLines = []
  for (const [pkg, r] of owners) {
    const paths = Array.isArray(r.payload?.paths) ? r.payload.paths : []
    ownerLines.push('- ' + (pkg ? '包「' + pkg + '」' : '本阶段交付') + '：' + String(r.payload?.summary ?? '') + (paths.length ? '（产出：' + paths.join('、') + '）' : ''))
  }
  const sections = []
  if (wave.scope !== 'consolidation') {
    sections.push('被审制品清单：' + NLART(task, stageId))
  }
  if (ownerLines.length) {
    sections.push('### 本阶段 Owner 交付摘要\n' + ownerLines.join('\n'))
  }
  if (wave.kind === 'verdict') {
    const { challenger } = currentReviewEvidence({ reports: stageReports, journal: task.journal, stage: stageId, stageEntrySeq: stageEntrySeqOf(task.journal), executionFloor: executionContractOf(task).executionFloor })
    if (challenger?.payload) {
      const rec = challenger.payload.recommendation
      const findings = (challenger.payload.findings ?? []).map((f) => '- [' + f.severity + ']' + (f.package ? '（包 ' + f.package + '）' : '') + ' ' + f.statement).join('\n')
      const emptyNote = rec === 'accept'
        ? '\n（无结构化 findings 条目；Challenger 已接受本轮交付，无待裁决分歧）'
        : '\n（无结构化 findings 条目，详见上方评审摘要）'
      sections.push(
        '### Challenger 评审结论（' + rec + '）\n' +
        String(challenger.payload.summary ?? '') +
        (findings ? '\n' + findings : emptyNote)
      )
    }
  }
  return sections.length ? '## 本轮被审交付与前序评审上下文\n\n' + sections.join('\n\n') : ''
}

// 与派单解析使用同一分隔方式；缺分隔符时不能让卡面和实际派单的路径错位。


// 续派回溯（F4）：沿 journal 倒序找同角色同包范围内最近一个有映射的派发 key——
// send_message 续派不登记新 key，映射链必然间断，只看紧邻 key 必断链；
// 遇 stage-advanced 事件停止（不跨阶段串线）；跳过 superseded 波的 key（F3 排除面）。
// D3（评审 B-F3 限定放宽）：无包波（challenger/expert 的 review/verdict，package=null）按"同角色"匹配上一派发；
// 包波必须同包同角色——全局放宽会让包2 respond 误继承包1 的 agent、续错会话。
// 消费方：dispatch-plan 的 waves 导出（expectedAgentId）与 wait-inflight 兜底重建（§7.3）共用。
// 续派目标解析：区分「正常找到可续映射」「因 session-reset 重开全新会话」「因旧会话已安全解除而有意新建」与「真正映射缺失」。
function resolveContinuationTarget({ journal, agentMaps, excludedKeys, releasedSessionIds = new Set() }, d) {
  const resetSeq = latestSessionResetSeq(journal, d)
  let sawUnmappedPostReset = false
  for (let i = journal.length - 1; i >= 0; i -= 1) {
    const e = journal[i]
    if (e.type === 'stage-advanced') break
    if (resetSeq >= 0 && (e.seq ?? -1) <= resetSeq) {
      return sawUnmappedPostReset
        ? { kind: 'missing', prevKey: null, sessionId: null }
        : { kind: 'session-reset', prevKey: null, sessionId: null, resetSeq }
    }
    if (e.type !== 'dispatched') continue
    const detail = e.detail
    if (detail.key === d.key) continue
    if (detail.role !== d.role) continue
    if (excludedKeys.has(detail.key)) continue
    if ((d.package ?? null) !== null && (detail.package ?? null) !== d.package) continue
    const mapped = agentMaps?.[detail.key]
    if (mapped) {
      if (releasedSessionIds.has(mapped)) return { kind: 'released', prevKey: detail.key, sessionId: mapped }
      return { kind: 'found', prevKey: detail.key, sessionId: mapped }
    }
    if (resetSeq >= 0 && (e.seq ?? -1) > resetSeq) sawUnmappedPostReset = true
  }
  return { kind: 'missing', prevKey: null, sessionId: null }
}


function continuationPrevKey({ journal, agentMaps, excludedKeys, releasedSessionIds }, d) {
  const res = resolveContinuationTarget({ journal, agentMaps, excludedKeys, releasedSessionIds }, d)
  return res.kind === 'found' ? res.prevKey : null
}

// 最近一次会话重置事件的 seq（同角色；包波同包，无包波匹配 package=null 的重置）。
function latestSessionResetSeq(journal, d) {
  let seq = -1
  for (const e of journal) {
    if (e.type !== 'session-reset') continue
    if (e.detail?.role !== d.role) continue
    if ((e.detail?.package ?? null) !== (d.package ?? null)) continue
    const current = e.seq ?? -1
    if (current > seq) seq = current
  }
  return seq
}

// 成员规则解析（包内/公共基线与项目 .team-work/rules 追加，见 rules.mjs）：按 role×teamScene 合成卡片三段文本。
// 只在该波真正派发或在途重建时调用，同一批次的同角色只解析一次；三段全空返回空字符串（卡上整段省略）。
// teamScenes 直接取自已加载的工作流定义（避免重复读盘，也避免集合缺失时的警告噪声）。
// 规则是增强不是门禁：读取失败由 rules.mjs 按"该层没有条目"降级，不阻塞派发。
async function memberRulesText({ projectRoot, workflow, teamScene, roles }) {
  const teamScenes = (workflow?.stages ?? [])
    .map((stage) => stage?.teamScene)
    .filter((scene) => typeof scene === "string" && scene)
  const texts = new Map()
  for (const role of new Set(roles)) {
    texts.set(role, composeMemberRules(await resolveMemberRules({ role, teamScene: teamScene ?? null, projectRoot, teamScenes })))
  }
  return texts
}

// 从被作废的 Owner 派单投影仍需核验的旧写者，消费 abortedKeys、受控未登记派单及 releasedKeys。
function writerSafetyOf(task, registry, targetWritable = null, restrictKeys = null) {
  const retired = restrictKeys ?? supersededKeys(task.journal)
  const aborted = abortedKeys(task.journal)
  const released = releasedKeys(task.journal, registry)
  const pathsOf = (entries) => {
    if (!Array.isArray(entries)) return null
    const paths = entries.map((entry) => typeof entry === "string" ? (validWritableSpec(entry) ? parseWritableEntry(entry).path : null) : entry?.path)
    return paths.every((p) => typeof p === "string" && validWritableSpec(p + ":kind")) ? paths.map(comparableWritablePath) : null
  }
  const target = targetWritable === null ? null : pathsOf(targetWritable)
  const conflicts = []
  const releasedList = []
  const undelivered = []
  for (const event of task.journal) {
    const d = event.detail
    if (event.type !== "dispatched" || d?.role !== "owner" || !retired.has(d.key)) continue
    if (aborted.has(d.key)) continue
    const wid = d.waveId ?? waveIdOf(task.journal, d.key)
    const hasReportOrActivity = task.journal.some((e) =>
      ((e.type === "report-committed" || e.type === "report-accepted") && e.detail?.dispatchKey === d.key) ||
      (e.type === "writer-activity" && e.detail?.key === d.key))
    const proof=task.journal.findLast(e=>e.type==='dispatch-superseded'&&e.detail.waveId===wid)?.detail.writerEvidence?.find(row=>row.key===d.key&&row.neverSent===true)
    if(proof&&!hasReportOrActivity&&!registry?.corrupt&&!registry?.mappings?.[d.key]){undelivered.push({waveId:wid,dispatchKey:d.key});continue}
    if (controlledDispatch(d) && (!d.continuation || d.rebuildsFreshSession) && d.deterministicTargetId && !registry?.corrupt && !registry?.mappings?.[d.key] && !hasReportOrActivity) {
      undelivered.push({ waveId: wid, dispatchKey: d.key })
      continue
    }
    const previous = pathsOf(d.writable)
    if (previous?.length === 0 || target?.length === 0) continue
    const overlaps = previous && target ? previous.flatMap((oldPath) => target.filter((newPath) => writablePathsOverlap(oldPath, newPath)).map((newPath) => ({ previous: oldPath, current: newPath }))) : []
    if (previous && target && overlaps.length === 0) continue
    const rel = released.byKey.get(d.key)
    if (rel) {
      releasedList.push({ waveId: wid, dispatchKey: d.key, sessionId: rel.sessionId, method: rel.method, quote: rel.quote, reason: rel.reason })
      continue
    }
    const mapped = registry?.mappings?.[d.key]
    const detTarget = controlledDispatch(d) && (!d.continuation || d.rebuildsFreshSession) && typeof d.deterministicTargetId === "string" && d.deterministicTargetId ? d.deterministicTargetId : null
    const sessionId = typeof mapped === "string" && mapped ? mapped : (typeof d.expectedAgentId === "string" && d.expectedAgentId ? d.expectedAgentId : detTarget)
    conflicts.push({ waveId: wid, dispatchKey: d.key, sessionId, mappingStatus: registry?.corrupt ? "unavailable" : sessionId ? "registered" : "unresolved", writable: d.writable ?? null, overlaps })
  }
  return {
    status: conflicts.length ? "unknown" : "not-required",
    required: conflicts.length > 0,
    conflicts,
    ...(releasedList.length ? { released: releasedList } : {}),
    ...(undelivered.length ? { undelivered } : {}),
    ...(conflicts.length ? { recovery: "核实旧会话已停止后，用 tw release-writer --task " + task.name + " --key <旧派单key> --quote <用户确认原话> --reason <说明> 解除后重试；无法核实时保留原会话与文件、不得派发重叠范围。" } : {}),
  }
}

// 在途派单重建（F3/F4）：当前未结波中尚无 report 的派发，重建完整派单文本（统一走 waves.inflightBatch）。
// §7.3 兜底三字段（dispatch 自身崩溃窗口的恢复事实，由 runtime 锁内投影——绑定层不直读账本）。
// 调用方约束：必须在任务锁内调用（registered 查 agents.json 与 journal 读取要求同一临界区）。
// - modelRef：journal dispatched 快照回填（历史 modelHint 读取时映射）；无快照时按文件 roles/packages 取值；
//   仍不可解析置 modelRefUnresolved（消费方不得据此创建，指 tw retire --wave 回收）；
// - expectedAgentId：仅续派条目——continuationPrevKey 回溯老 key 查 mappings；
// - promptFull：仅续派条目——全量 prompt 变体（C②：断链 fresh 重建/空壳补发用，绑定层只选用不拼装）；
// - registered：锁内查 mappings 该 key 有无对应代理（tw-dispatch 判定链的判定事实；
//   agents.json 缺失/损坏时字段降级为缺失，消费方透传不补派）。
// 规则（memberRules）按每个在途条目的 role 重建同文本，与首派卡一致；只在本次真正重建时读盘。
async function inflightDispatches(projectRoot, task, stageId,{includePrompt=true}={}) {
  const stageDef = task.workflow.stages.find((st) => st.id === stageId)
  const inflight = inflightBatch({ journal: task.journal, reports: task.reports })
  if (!inflight) return []

  // 已有派单时 agents.json 缺失或损坏均为未知：registered 不落假值，由宿主保留 ID 并核对。
  const registry = await readRegistry(task)
  const mappings = registry.mappings
  const registryCorrupt = registry.corrupt
  const roles = normalizeRoleEntries(registry.roles).roles
  const excludedKeys = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
  const released = releasedKeys(task.journal, registry)
  return inflight.open.map((d) => {
    // 模型投影：journal 已记录的 ModelRef（历史 modelHint 读取时映射）→ 文件里的 pkg.model ?? roles[role]；
    // 仍不可解析置 modelRefUnresolved（消费方不得据此创建，指 tw retire --wave 回收）。
    let modelRef = refFromDispatchDetail(d)
    let modelSource = modelRef ? (d.modelRef ? d.modelSource ?? "roles" : "legacy-journal") : null
    if (!modelRef) {
      const fallback = modelRefForDispatch(task, roles, d.role, d.package ?? null)
      if (!fallback.error) { modelRef = fallback.modelRef; modelSource = fallback.source }
    }
    const card={key:d.key,waveId:d.waveId,role:d.role,package:d.package,round:d.round,kind:d.kind,continuation:d.continuation,writable:d.writable,briefVersion:d.briefVersion,...(modelRef?{modelRef,modelSource}:{})}
    // §4.1 冻结正文优先：journal 有该 key 的冻结派单正文时，在途重建直接采用冻结版本，
    // 不按当前任务/规则状态重新渲染（规则热更或渲染逻辑升级不得改变已发出派单的口径）。
    const hasFrozen = typeof d.prompt === "string" && Boolean(d.prompt)
    if (includePrompt&&hasFrozen) {
      card.prompt = d.prompt
      if (typeof d.promptFull === "string" && d.promptFull) card.promptFull = d.promptFull
      else delete card.promptFull
    }
    // 正文从 journal 恢复；已记录摘要原样导出供宿主比较，缺摘要或旧派单不冒充可验证的冻结事实。
    const hasDigest = typeof d.promptDigest === "string" && /^[a-f0-9]{64}$/.test(d.promptDigest)
    const expectsFull = Boolean(d.continuation || d.promptFull)
    const hasFullDigest = !expectsFull || (typeof d.promptFull === "string" && d.promptFull && typeof d.promptFullDigest === "string" && /^[a-f0-9]{64}$/.test(d.promptFullDigest))
    card.promptFrozen = Boolean(d.briefVersion===1&&hasFrozen && hasDigest && hasFullDigest&&sha256(d.prompt)===d.promptDigest&&(!expectsFull||sha256(d.promptFull)===d.promptFullDigest))
    if(includePrompt&&hasFrozen&&hasDigest)card.promptDigest=d.promptDigest
    if (card.promptFull) card.promptFullDigest = hasFrozen && typeof d.promptFullDigest === "string" ? d.promptFullDigest : sha256(card.promptFull)
    if (d.role === "owner") {
      const safety = writerSafetyOf(task, registry, d.writable)
      if (safety.required) card.writerSafety = safety
    }
    const target = d.continuation
      ? resolveContinuationTarget({ journal: task.journal, agentMaps: mappings, excludedKeys, releasedSessionIds: released.sessionIds }, d)
      : null
    return {
      ...card,
      dispatchKey: card.key,  // D4：输出层补 dispatchKey（与 dispatch-plan waves[] 字段统一；key 字段保留兼容）
      briefVersion:d.briefVersion,hostControlled:controlledDispatch(d),
      ...(controlledDispatch(d) ? { managedBy: "dsh-dispatch" } : {}),
      ...(d.causeDecisionId ? { causeDecisionId: d.causeDecisionId } : {}),
      ...(d.rebuildsFreshSession ? { rebuildsFreshSession: true } : {}),
      ...(modelRef ? { modelRef, modelSource } : {}),
      ...(modelRef ? {} : { modelRefUnresolved: true }),
      ...(target?.kind === "found" ? { expectedAgentId: target.sessionId } : {}),
      ...(target?.kind === "released" ? { expectedAgentIdReleased: { prevKey: target.prevKey, sessionId: target.sessionId } } : {}),
      ...(target?.kind === "session-reset" ? { sessionReset: true } : {}),
      ...(target?.kind === "missing" ? { expectedAgentIdMissing: true } : {}),
      // mappedAgentId：该 key 已登记的 childId 值（判定链四态用：registered=true ≠ 子代理存在，
      // 消费方按四态处置——活→等待/冷归属一致→冷唤醒/异主→接管冲突/无记录→同 id 重建；机器防双发的事实源，P4 投影）
      ...(registryCorrupt ? {} : mappings[card.key] ? { mappedAgentId: mappings[card.key] } : {}),
      ...(registryCorrupt ? {} : { registered: Boolean(mappings[card.key]) }),
      ...(registryCorrupt ? { registeredUnresolved: registryCorrupt } : {}),
    }
  })
}

// ── 档位、ModelRef 与任务角色/包级模型（方案 §3；派发期零配置反查）──────────────────
// roles 在 open 一次性解析并写入 agents.json，tw roles 显式更新；packages[].model 在 plan 物化；
// 派发只读 pkg.model ?? roles[role]，不再在派发期解析 tier 配置。档位只用于初始化与展示溯源。
const TIER_RANK = { junior: 1, senior: 2, expert: 3 }
function ownerTierWithRisk(task, sp) {
  const base = sp.ownerTier
  const up = task?.policy?.riskTiers?.[task?.intent?.risk]
  if (!base) return up ?? null // 场景与 roles 都缺时，riskTiers 仍是显式配置；否则保持 null（unresolved）
  return up && (TIER_RANK[up] ?? 0) > (TIER_RANK[base] ?? 0) ? up : base
}

// 展示与权重用的角色档位（不再读包 tier；包级只存具体 ModelRef）。缺配置时明确 unresolved，
// 不再用 junior/expert 字面量掩盖配置缺口。
function roleTierFor(task, sp, role) {
  if (role === "owner") return ownerTierWithRisk(task, sp) ?? "unresolved"
  if (role === "challenger") return sp.challengerTier ?? "unresolved"
  return sp.expertTier ?? "unresolved"
}

// 档位溯源只报真实来源（E3）：场景、roles 兜底、risk 覆盖逐项记录；缺配置如实标 unresolved，
// 不得伪报 "policy.roles.owner=..."。角色模型来源是 journal roles-initialized/modelRef，不在此。
function tierProvenanceOf(task, policy, stageDef, role) {
  const sceneId = stageDef?.teamScene ?? "implementation"
  const scene = policy?.scenes?.[sceneId] ?? {}
  const risk = task?.intent?.risk
  const up = policy?.riskTiers?.[risk]
  const field = role === "owner" ? "ownerTier" : role === "challenger" ? "challengerTier" : null
  const sceneTier = field ? scene[field] ?? null : null
  const roleTier = role === "owner" ? policy?.roles?.owner ?? null : role === "challenger" ? policy?.roles?.challenger ?? null : policy?.roles?.expert ?? null
  const base = sceneTier ?? roleTier
  const parts = []
  if (sceneTier) parts.push("scene." + sceneId + "." + field + "=" + sceneTier)
  else if (roleTier) parts.push("policy.roles." + role + "=" + roleTier)
  if (role === "owner" && up && base && (TIER_RANK[up] ?? 0) > (TIER_RANK[base] ?? 0)) parts.push("policy.riskTiers." + risk + "=" + up)
  else if (role === "owner" && up && !base) parts.push("policy.riskTiers." + risk + "=" + up)
  if (!parts.length) {
    return field
      ? "unresolved：scene." + sceneId + "." + field + " 与 policy.roles." + role + " 均缺失"
      : "unresolved：policy.roles." + role + " 缺失"
  }
  return parts.join(" + ")
}

function describeModelRef(ref) {
  if (!ref) return "（unresolved）"
  return ref.provider + "/" + ref.modelName + "（推理强度 " + (ref.effort ?? "省略") + "）"
}

// 既有派单的映射缺失、结构损坏或非 JSON 均为未知，不能以空映射冒充可靠未登记。
async function readRegistry(task) {
  try {
    const agents=task.journal.findLast(e=>e.type==='registry-committed')?.detail?.registry??{roles:{},mappings:{}}
    if(!recordObject(agents)||!recordObject(agents.mappings)||Object.values(agents.mappings).some(id=>typeof id!=='string'||!id.trim()||id!==id.trim()))throw Error('权威映射形状损坏')
    return {mappings:agents.mappings,roles:agents.roles,agents,corrupt:null}
  }catch(error){return {mappings:{},roles:null,agents:null,corrupt:String(error.message??error)}}
}

async function updateAgents(task, mutate, events=[]) {
  const registry = await readRegistry(task)
  if (registry.corrupt) throw fail('AGENTS_STATE_CORRUPT', '成员映射账本不可验证：' + registry.corrupt + '；保留原文件和 sessionId，核对恢复后重试。')
  const next = { ...registry.agents, mappings: { ...registry.mappings } }
  await mutate(next)
  await appendEventsUnlocked(task,[{type:"registry-committed",detail:{registry:next}},...events])
  task.registry=next
  await atomicJson(path.join(task.root, 'agents.json'), next)
  return { agents: next, rebuilt: null }
}

function normalizeRoleEntries(raw) {
  const roles = {}
  const invalid = []
  if (raw === null || raw === undefined) return { roles, invalid, present: false }
  if (typeof raw !== "object" || Array.isArray(raw)) return { roles, invalid: [{ role: null, reason: "roles 不是对象" }], present: true }
  for (const key of Object.keys(raw)) {
    if (!ROLE_KEYS.includes(key)) {
      invalid.push({ role: key, reason: "未知角色键（只允许 owner/challenger/expert）" })
      continue
    }
    try {
      roles[key] = normalizeModelRef(raw[key], "roles." + key)
    } catch (error) {
      invalid.push({ role: key, reason: String(error?.message ?? error) })
    }
  }
  return { roles, invalid, present: true }
}

// 按当前调用快照把三个角色解析成 ModelRef（open 初始化 / tw roles --resolve 共用）。
// 缺档或候选池空 → 该角色 unresolved（不猜默认值），不阻塞 open。
async function resolveRoleModels({ task, workflow, policy }) {
  const resolved = await resolveTiers()
  const state = deriveTask(task)
  const stageDef = workflow.stages.find((s) => s.id === state.stage)
  const sp = scenePolicy(policy, stageDef?.teamScene ?? "implementation", { intent: task.intent, stageId: state.stage, stageDef })
  const requiredRoles = requiredRolesForTask(task, { useProposed: true })
  // 家族去重只在同一档位内有效：不同角色若落在同一档，才需要错开家族。
  const usedFamiliesByTier = new Map()
  const details = []
  const roles = {}
  for (const role of ROLE_KEYS) {
    const tier = role === "expert" ? sp.expertTier : role === "owner" ? ownerTierWithRisk(task, sp) : sp.challengerTier
    const tierProvenance = tierProvenanceOf(task, policy, stageDef, role)
    let modelRef = null
    let reason = null
    if (!tier) reason = "角色 " + role + " 的档位未配置（scene." + (stageDef?.teamScene ?? "implementation") + " 与 policy.roles." + role + " 均缺失，unresolved）"
    else if (!resolved.tiers[tier]?.pool?.length) reason = "档位 " + tier + " 在当前调用快照未解析（unresolved）"
    else {
      const usedFamilies = usedFamiliesByTier.get(tier) ?? []
      const hint = computeModelHint(resolved.tiers[tier], usedFamilies)
      if (!hint) reason = "档位 " + tier + " 候选池为空"
      else {
        try {
          modelRef = modelRefFromHint(hint)
          if (modelRef?.family) usedFamiliesByTier.set(tier, [...usedFamilies, modelRef.family])
        } catch (error) {
          reason = String(error?.message ?? error)
        }
      }
    }
    if (modelRef) roles[role] = modelRef
    details.push({ role, tier: tier ?? null, tierProvenance, modelRef, effortState: modelRef ? (modelRef.effort ? "configured" : "omitted") : "unresolved", resolution: modelRef ? "resolved" : requiredRoles.includes(role) ? "unresolved" : "not-required", ...(reason ? { reason } : {}) })
  }
  return { roles, details, warnings: resolved.warnings, profile: resolved.profile, entryId: resolved.entryId, source: resolved.source }
}

function refFromDispatchDetail(detail) {
  if (!detail) return null
  if (detail.modelRef) {
    try { return normalizeModelRef(detail.modelRef) } catch { return null }
  }
  // 兼容历史 journal：modelHint{provider,model,effort,family} → ModelRef（不重写历史行）。
  try { return modelRefFromHint(detail.modelHint) } catch { return null }
}

function lastDispatchedModelRef(task, role) {
  for (let i = task.journal.length - 1; i >= 0; i -= 1) {
    const event = task.journal[i]
    if (event.type !== "dispatched" || event.detail?.role !== role) continue
    const ref = refFromDispatchDetail(event.detail)
    if (ref) return ref
  }
  return null
}

// 同角色同包最近一条派发模型：会话起始映射缺失时的保守降级（比全任务最早更接近当前会话，
// 但仍不用于替代 sessionFirstModelRef 的正常路径）。
function lastDispatchModelRefFor(task, role, pkg = null) {
  for (let i = task.journal.length - 1; i >= 0; i -= 1) {
    const event = task.journal[i]
    if (event.type !== "dispatched" || event.detail?.role !== role) continue
    if ((event.detail.package ?? null) !== (pkg ?? null)) continue
    const ref = refFromDispatchDetail(event.detail)
    if (ref) return ref
  }
  return null
}

// 全任务最早一条同角色同包派发模型：仅作旧任务/无映射数据的降级基准（不用于新会话比较）。
function firstDispatchModelRef(task, role, pkg = null) {
  for (const event of task.journal) {
    if (event.type !== "dispatched" || event.detail?.role !== role) continue
    if ((event.detail.package ?? null) !== (pkg ?? null)) continue
    const ref = refFromDispatchDetail(event.detail)
    if (ref) return ref
  }
  return null
}

// 当前阶段与最近一次同角色同包 session-reset 之后的边界 seq（纯函数）：
// 会话首派模型必须以"当前会话 + 当前阶段"为范围，不能拿重置前/上一阶段的旧会话比较。
function sessionBoundarySeq(task, role, pkg = null) {
  let boundary = -1
  for (const event of task.journal) {
    if (event.type === "stage-advanced") boundary = Math.max(boundary, event.seq ?? -1)
    else if (event.type === "session-reset" && event.detail?.role === role && (event.detail.package ?? null) === (pkg ?? null)) boundary = Math.max(boundary, event.seq ?? -1)
  }
  return boundary
}

// 当前会话首派模型：边界之后、映射到该 sessionId 的最早一条派发模型（E1 修复）。
// mismatchedMappings / 旧任务缺起始 key 映射时，由调用方回退 firstDispatchModelRef 降级，不在这里猜。
function sessionFirstModelRef(task, mappings, role, pkg, sessionId) {
  if (!sessionId || !mappings) return null
  const boundary = sessionBoundarySeq(task, role, pkg)
  for (const event of task.journal) {
    if (event.type !== "dispatched" || event.detail?.role !== role) continue
    if ((event.seq ?? -1) <= boundary) continue
    if ((event.detail.package ?? null) !== (pkg ?? null)) continue
    if (mappings[event.detail.key] !== sessionId) continue
    const ref = refFromDispatchDetail(event.detail)
    if (ref) return ref
  }
  return null
}

function latestSessionForRole(task, mappings, role) {
  const excluded = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
  for (let i = task.journal.length - 1; i >= 0; i -= 1) {
    const event = task.journal[i]
    if (event.type !== "dispatched" || event.detail?.role !== role) continue
    if (excluded.has(event.detail.key)) continue
    const mapped = mappings?.[event.detail.key]
    if (typeof mapped === "string" && mapped) return { key: event.detail.key, sessionId: mapped, package: event.detail.package ?? null }
  }
  return null
}

// 角色溯源（journal roles-initialized / role-models-changed 只增事实）：卡面与 tw roles 共用。
function roleMeta(task) {
  const meta = new Map()
  for (const event of task.journal) {
    if (event.type === "roles-initialized") {
      if (!event.detail?.partial) meta.clear()
      for (const entry of event.detail?.roles ?? []) meta.set(entry.role, { ...entry })
    } else if (event.type === "role-models-changed") {
      for (const change of event.detail?.changes ?? []) {
        const prev = meta.get(change.role) ?? { role: change.role }
        const to = change.to ?? null
        meta.set(change.role, { ...prev, ...change, tier: change.tier ?? null, tierProvenance: change.tierProvenance ?? null, modelRef: to, effortState: to ? (to.effort ? "configured" : "omitted") : "unresolved", resolution: to ? "resolved" : "unresolved" })
      }
    }
  }
  return meta
}

function profileOf(task) {
  return task.journal.filter((e) => e.type === "roles-initialized").at(-1)?.detail?.profile ?? "unresolved"
}

function roleDetailsForCard(task, roles, invalid = []) {
  const meta = roleMeta(task)
  return ROLE_KEYS.map((role) => {
    const previous = meta.get(role) ?? {}
    const modelRef = roles?.[role] ?? null
    return {
      role,
      modelRef,
      effortState: modelRef ? (modelRef.effort ? "configured" : "omitted") : "unresolved",
      tier: previous.tier ?? null,
      tierProvenance: previous.tierProvenance ?? null,
      ...(modelRef ? {} : { reason: invalid.find((i) => i.role === role)?.reason ?? previous.reason ?? "未解析（缺配置或未初始化）" }),
    }
  })
}

// ── 意图确认门（§3.4）：复用 decisions/journal，不新增存储 ─────────────────────────
// 旧卡沿用原投影；新版加入实际入口与首派范围，不含时间戳、decisionId 或 profile。
function parseUserDirection(value, allowAmend = false) {
  if (value === undefined) return null
  const dir = parseJsonArg(value, "--user-direction")
  const issues = []
  if (!recordObject(dir)) issues.push({ flag: "--user-direction", rule: "direction-shape", expected: "object" })
  else {
    if (typeof dir.quote !== "string" || !dir.quote.trim()) issues.push({ flag: "--user-direction", path: "quote", rule: "direction-quote", expected: "非空真实用户原话" })
    if (!recordObject(dir.fields)) issues.push({ flag: "--user-direction", path: "fields", rule: "direction-fields", expected: "object" })
    for (const key of Object.keys(dir)) if (!["quote", "fields", ...(allowAmend ? ["amend"] : [])].includes(key)) issues.push({ flag: "--user-direction", path: key.slice(0, 120), rule: "direction-key" })
    if (dir.amend !== undefined && !recordObject(dir.amend)) issues.push({ flag: "--user-direction", path: "amend", rule: "direction-amend", expected: "object" })
  }
  if (issues.length) throw fail("USAGE", "--user-direction 需要 {quote, fields}；quote 非空，fields 是实际字段到值或数组条目的对象。只有实际人工门返工可另提供 amend。", { issues })
  if (allowAmend) rejectDuplicateReplaceKeys(value, ["amend", "replace"])
  return dir
}

// 规范化覆盖：任务/阶段全回策略时不写额外键，保持原有快照与摘要口径。
function reviseExpertReview(original, { expertReview, expertStages = [] }, workflow) {
  const review = { ...original }
  const stages = new Map(Object.entries(review.stages ?? {}))
  if (expertReview !== undefined) {
    if (!COMMAND_SPECS.open.flags["expert-review"].enum.includes(expertReview)) throw fail("USAGE", "--expert-review 只能是 policy|require|skip", { issues: [{ flag: "--expert-review", rule: "expert-review" }] })
    if (expertReview === "policy") delete review.default
    else review.default = expertReview
  }
  const seen = new Set()
  for (const spec of expertStages) {
    const pair = typeof spec === "string" && spec.match(/^([^=]+)=(require|skip|policy|inherit)$/)
    if (!pair || !workflow.stages.some((s) => s.id === pair[1])) throw fail("USAGE", "--expert-stage 需要工作流阶段=policy|require|skip|inherit", { issues: [{ flag: "--expert-stage", rule: "expert-stage" }] })
    const [, stage, setting] = pair
    if (seen.has(stage)) throw fail("USAGE", "同一阶段的裁决设置只能指定一次：" + stage, { issues: [{ flag: "--expert-stage", rule: "expert-stage" }] })
    seen.add(stage)
    if (setting === "inherit") stages.delete(stage)
    else stages.set(stage, setting)
  }
  if (!review.default) for (const [stage, setting] of stages) if (setting === "policy") stages.delete(stage)
  if (stages.size) review.stages = Object.fromEntries(stages)
  else delete review.stages
  return Object.keys(review).length ? review : null
}

function expertField(field) {
  return field === "intent.expertReview.default" || field.startsWith("intent.expertReview.stages.")
}

function intakeSnapshot(args) {
  const task = args.task
  return contractSnapshot({ ...args, includeExpert: protectedIntake(task.scope?.intakeVersion) || Boolean(task.intent?.expertReview && latestConfirmedIntake(task)) })
}

async function guardExecutionChange(task, before, after, { committing = false, registry = undefined } = {}) {
  if (!newSemantics(task.intent)) return
  const stage = currentStageOf(task.journal, task.scope)
  const previous = before ?? latestConfirmedIntake(task)?.snapshot
  if (previous && sameValue(executionProjection(previous, stage, task.workflow), executionProjection(after, stage, task.workflow))) return
  if (task.journal.some((e) => e.type === "task-completed")) throw fail("TASK_COMPLETED", "阶段合同只能在未完成任务内变更。")
  const inflight = inflightBatch(task)
  if (inflight) throw fail("USAGE", "当前有在途派发（" + inflight.open.map((d) => d.key).join("、") + "），不能切换实质合同；先等待安全完成，或按原规则作废并核对旧写者实际停写。", { issues: [{ rule: "contract-inflight" }] })
  // 作废只表示报告失效，不是物理停写；沿既有停写保护，无法核验时保留旧合同。
  const ranges = (snapshot) => snapshot?.packages.length ? snapshot.packages.flatMap((p) => p.writable) : stageWritable(snapshot, task.scope.entry, stage)
  const oldRange = ranges(previous), newRange = ranges(after)
  const affected = oldRange || newRange ? [...(oldRange ?? []), ...(newRange ?? [])].filter((w) => w !== "none") : null
  const reg = registry === undefined ? await readRegistry(task) : registry
  if (writerSafetyOf(task, reg, affected).required) throw fail("USAGE", "存在与受影响范围重叠、已作废但未能证明停写的旧写者；保留原合同，先核对旧会话（tw release-writer）或按原合法恢复出口处理。", { issues: [{ rule: "contract-writer" }] })
  const baselines = deliverBaselines({ journal: task.journal, reports: task.reports.filter((r) => r.stage === stage) })
  for (const [id, base] of baselines) {
    const pkg = after.packages.find((p) => p.id === id)
    const writable = id == null && !after.packages.length ? stageWritable(after, task.scope.entry, stage) : pkg?.writable
    const files = base.report.files
    if (!writable || !Array.isArray(files) || !writableIncludes(parseWritableScope(writable), files.map((f) => ({ path: f.path, artifactKind: f.kind })))) {
      throw fail("USAGE", "实质合同变更会使当前包 " + (id ?? "单 Owner") + " 的有效交付 " + base.report.reportId + "（" + (files ?? []).map((f) => f.path + ":" + f.kind).join("、") + "）失去原合法归属；保留原制品，核对计划或请用户决定合法停止/新任务，不自动迁移。", { issues: [{ rule: "contract-ownership" }] })
    }
  }
  if (committing && !previous && baselines.size && !latestConfirmedIntake(task)?.unavailable) throw fail("INTAKE_UNCONFIRMED", "已有交付但无可核验的历史意图基准；先核对原事实并确认恢复。")
}

function intakeConfirmation(task) {
  const issued = task.journal.filter((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE && effectiveIntakeIssued(task, event.detail)).at(-1)?.detail
  return acceptedIntakeFor(task, issued)
}

function checkIntakeVersion(task) {
  const cards = task.journal.filter((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE).map((event) => event.detail)
  const decisions = (task.decisions ?? []).filter((decision) => decision.gateId === INTAKE_GATE)
  const v2 = protectedIntake(task.scope?.intakeVersion)
  if ((v2 && (cards.some((card) => card.intakeVersion !== task.scope.intakeVersion) || decisions.some((decision) => decision.intakeVersion !== task.scope.intakeVersion))) ||
      (!v2 && (cards.some((card) => card.intakeVersion === 2) || decisions.some((decision) => decision.intakeVersion === 2)))) {
    throw fail("STATE_CORRUPT", "任务范围、意图卡或决定的版本标识缺失或不一致；请核对并恢复事实，不能按旧卡处理。")
  }
}

function checkIntakeFacts(task) {
  checkIntakeVersion(task)
  if (!protectedIntake(task.scope?.intakeVersion)) return
  const intent = task.intent
  const stage = task.workflow?.stages?.find((entry) => entry.id === task.scope.entry)
  const validStrings = (value) => Array.isArray(value) && value.every((item) => typeof item === "string")
  if (!intent || typeof intent !== "object" || Array.isArray(intent) || typeof intent.objective !== "string" || typeof intent.rawRequirement !== "string" ||
      ![intent.constraints,intent.exclusions,intent.acceptance].every(refFormat(task.journal)?clauseList:validStrings) ||
      !Array.isArray(intent.gaps) || intent.gaps.some((gap) => !gap || typeof gap !== "object" || Array.isArray(gap)) ||
      !intent.scope || typeof intent.scope !== "object" || Array.isArray(intent.scope) || !stage ||
      !task.scope.completion || typeof task.scope.completion !== "object" || Array.isArray(task.scope.completion) ||
      (stage.outputs !== undefined && !validStrings(stage.outputs))) {
    throw fail("STATE_CORRUPT", "任务意图、范围或入口阶段的事实损坏；请检查并恢复后再确认。")
  }
  if (intent.expertReview !== undefined) {
    const review = intent.expertReview
    if (!recordObject(review) || Object.keys(review).some((key) => !["default", "stages"].includes(key)) ||
        review.default !== undefined && !["require", "skip"].includes(review.default) ||
        review.stages !== undefined && (!recordObject(review.stages) || Object.entries(review.stages).some(([stage, setting]) => !task.workflow.stages.some((s) => s.id === stage) || !["require", "skip", "policy"].includes(setting))) ||
        !sameValue(review, reviseExpertReview(review, {}, task.workflow))) throw fail("STATE_CORRUPT", "裁决覆盖配置损坏；请核对并恢复意图事实。")
  }
  if (task.packages !== null) {
    if (!Array.isArray(task.packages)) throw fail("STATE_CORRUPT", "包计划损坏；请检查并恢复计划。")
    const ids = new Set()
    const writables = []
    for (const pkg of task.packages) {
      if (!pkg || typeof pkg.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(pkg.id) || ids.has(pkg.id) ||
          !validStrings(pkg.writable) || !pkg.writable.length || !pkg.writable.every(validWritableSpec) || !(refFormat(task.journal)?clauseList(pkg.done):validStrings(pkg.done)&&pkg.done.every(item=>item.trim())) || !pkg.done.length ||
          (pkg.dependsOn !== undefined && !validStrings(pkg.dependsOn))) {
        throw fail("STATE_CORRUPT", "包计划不完整或损坏；请检查并重新登记完整计划。")
      }
      ids.add(pkg.id)
      // 旧版 Windows 曾接受分隔符别名重叠；在确认或派发前重验这些已有计划。
      if (path.sep === "\\") {
        for (const declaration of pkg.writable) {
          const rel = parseWritableEntry(declaration).path
          const comparable = comparableWritablePath(rel)
          const overlap = writables.find((item) => writablePathsOverlap(item.comparable, comparable))
          if (overlap) throw fail("STATE_CORRUPT", "包计划可写范围重叠：" + overlap.pkg + " 的 " + overlap.rel + " 与 " + pkg.id + " 的 " + rel + "；如有在途波请先完成或作废，再用 tw plan 修正互斥范围并重新确认。")
          writables.push({ pkg: pkg.id, rel, comparable })
        }
      }
    }
  }
}
function assertCompleteIntake(task, roles) {
  if (!protectedIntake(task.scope?.intakeVersion)) return
  checkIntakeFacts(task)
  if (typeof task.intent?.rawRequirement !== "string" || !task.intent.rawRequirement.trim()) throw fail("INTAKE_RAW_REQUIRED", "签发确认卡前须提供完整用户原始需求。")
  if (!task.scope?.entry || !task.scope?.completion || !task.workflow?.stages?.some((stage) => stage.id === task.scope.entry)) throw fail("STATE_CORRUPT", "任务范围或入口阶段损坏，请检查并恢复。")
  const unresolved = requiredRolesForTask(task, { useProposed: true }).filter((role) => !roles[role])
  if (unresolved.length) throw fail("INTAKE_ROLES_UNRESOLVED", "角色模型未解析：" + unresolved.join("、"))
  if (Array.isArray(task.packages) && task.packages.length) {
    for (const pkg of task.packages) {
      if (!pkg || typeof pkg.id !== "string" || !pkg.id || !pkg.model || !Array.isArray(pkg.writable) || !pkg.writable.length || !Array.isArray(pkg.done) || !pkg.done.length || !Array.isArray(pkg.dependsOn ?? [])) throw fail("STATE_CORRUPT", "包计划不完整，请检查并重新登记完整计划后再签卡。")
      normalizeModelRef(pkg.model, "packages." + pkg.id + ".model")
    }
  } else if (!Array.isArray(stageWritable(task.scope,task.scope.entry,currentStageOf(task.journal,task.scope))) || !stageWritable(task.scope,task.scope.entry,currentStageOf(task.journal,task.scope)).length ||
      !(stageWritable(task.scope,task.scope.entry,currentStageOf(task.journal,task.scope)).length===1&&stageWritable(task.scope,task.scope.entry,currentStageOf(task.journal,task.scope))[0]==="none")&&!stageWritable(task.scope,task.scope.entry,currentStageOf(task.journal,task.scope)).every(validWritableSpec)) {
    const outputs = (task.workflow?.stages?.find((stage) => stage.id === task.scope.entry)?.outputs ?? []).join("、")
    throw fail("DISPATCH_INPUT_REQUIRED", "单 Owner 需先由 plan 明确项目相对路径（实际阶段产出：" + (outputs || "无") + "）；唯一产物可用 --path，其他用 --writable；明确空写界用 --no-files。")
  }
}

// 除快照自洽外，新版还要求它对应最新签发并完成的意图卡；历史已接受卡不能复活。
function currentConfirmedIntake(task) {
  const confirmed = latestConfirmedIntake(task)
  if (!confirmed || confirmed.unavailable) return null
  const changed = task.journal.some((e) => e.seq > confirmed.seq && e.type === "intent-prepared" && e.detail?.changes?.length)
  const current = intakeConfirmation(task)
  return !changed && (confirmed.direct || current?.decisionId === confirmed.decisionId) ? confirmed : null
}

function directionClaims(direction, writableField) {
  const claims = new Map(Object.entries(direction?.fields ?? {}))
  if (writableField && claims.has("writable")) claims.set(writableField, claims.get("writable"))
  const review = claims.get("intent.expertReview")
  if (recordObject(review)) {
    // 整对象逐键认领；省略的键不是对其他字段的授权。
    if (Object.hasOwn(review, "default") && !claims.has("intent.expertReview.default")) claims.set("intent.expertReview.default", review.default)
    if (recordObject(review.stages)) for (const [stage, value] of Object.entries(review.stages)) {
      const field = "intent.expertReview.stages." + stage
      if (!claims.has(field)) claims.set(field, value)
    }
  }
  if (Array.isArray(claims.get("packages"))) {
    const packages = claims.get("packages")
    claims.set("packages.$order", packages.map((pkg) => typeof pkg === "string" ? pkg : pkg?.id ?? null))
    for (const pkg of packages) if (recordObject(pkg) && typeof pkg.id === "string") {
      for (const key of ["model", "writable", "done", "dependsOn"]) if (Object.hasOwn(pkg, key)) claims.set("packages[" + pkg.id + "]." + key, pkg[key])
    }
  }
  return claims
}

function normalizedClaim(field, value) {
  if(field==="intent.access"&&value!=null){try{return normalizeAccess(value)}catch{return undefined}}
  if ((field.startsWith("roles.") || field.endsWith(".model")) && value != null) {
    try { return typeof value === "string" ? parseRoleAssignment("owner=" + value).modelRef : normalizeModelRef(value) } catch { return undefined }
  }
  if (field === "firstWritable" || field.startsWith("writableByStage.") || field.endsWith(".writable")) {
    if (Array.isArray(value)) return value.map((entry) => typeof entry === "string" ? comparableWritablePath(entry) : entry)
  }
  return value
}

function expandDirectionClauses(direction,snapshot,preparation){
  if(!direction||!preparation)return direction
  const fields={...direction.fields},values=listsOf(snapshot.intent,snapshot.packages),expand=(field,claim)=>expandClauseClaim(field,values[field],claim,snapshot,preparation.declared,{retained:preparation.reused===true})
  for(const field of Object.keys(fields))if(clauseField(field))fields[field]=expand(field,fields[field])
  if(Array.isArray(fields.packages))fields.packages=fields.packages.map(p=>typeof p==="string"?p:{...p,...(p.done?{done:expand("packages["+p.id+"].done",p.done)}:{})})
  if(Array.isArray(fields["intent.routeRequests"]))try{fields["intent.routeRequests"]=bindRouteClauses(fields["intent.routeRequests"],snapshot.intent,preparation.declared)}catch{/* 无法对应实际条款的原话仍待确认。 */}
  if(fields["intent.access"]?.successors)fields["intent.access"]={...fields["intent.access"],successors:fields["intent.access"].successors.map(s=>({...s,...(s.packages?{packages:s.packages.map(p=>({...p,done:expand(successorField(s,p.id),p.done)}))}:{})}))}
  return {...direction,fields}
}
function matchesClaim(obligation, claim, snapshot) {
  if(obligation.field==='intent.checkScopeChanges'&&Array.isArray(claim)){const actual=Object.hasOwn(obligation,'item')?[obligation.item]:obligation.value;const rows=Array.isArray(actual)?actual.map(scopeChangeClaim):[];const values=claim.map(r=>typeof r.failure==="string"?r:r.failure?{failure:r.failure,field:r.field,obligation:r.obligation,reason:r.reason}:scopeChangeClaim(r));return Object.hasOwn(obligation,'item')?values.some(r=>sameValue(r,rows[0])):sameValue(values,rows)}
  const normalized = normalizedClaim(obligation.field, claim)
  if (expertField(obligation.field) && obligation.value === null) {
    if (normalized === null) return true
    if (obligation.field === "intent.expertReview.default") return normalized === "policy"
    // 无任务默认时 policy 与 inherit 的规范化删除才等价；有任务默认必须分别认领。
    return normalized === "inherit" || normalized === "policy" && !snapshot?.intent?.expertReview?.default
  }
  if (!Object.hasOwn(obligation, "item")) {
    const actual = normalizedClaim(obligation.field, obligation.value)
    if (normalized && actual && (obligation.field.startsWith("roles.") || obligation.field.endsWith(".model"))) {
      // 模型族是物化时可自动补齐的审计属性；用户显式提交时仍执行精确匹配。
      return modelRefsEqual(normalized, actual) && (normalized.family === undefined || normalized.family === actual.family)
    }
    return sameValue(normalized, actual)
  }
  const item = normalizedClaim(obligation.field, [obligation.item])[0]
  return Array.isArray(normalized) && normalized.some((entry) => sameValue(entry, item))
}

// 准备事件只记实际规范化值及匹配的具体差异；覆盖依据不横跨写入口或过期候选。
function intentPreparation(task, before, after, direction, touched, writableField = null) {
  const changes = intakeFieldChanges(before, after)
  const base = latestConfirmedIntake(task)
  const claims = directionClaims(direction, writableField)
  if (before == null && direction?.quote === after.intent.rawRequirement) claims.set("intent.rawRequirement", direction.quote)
  const staged = { seq: task.journal.length + 1, type: "intent-prepared", detail: { changes } }
  const prepares = task.journal.filter((e) => e.seq > (base?.seq ?? 0) && e.type === "intent-prepared" && Array.isArray(e.detail?.changes))
  const localObligations = intentObligations(before, after)
  const obligations = [...directObligations(base, after, [...prepares, staged]), ...localObligations]
  let allowedGrantClaim=true
  if(base?.snapshot&&changes.some(c=>c.field==="intent.access")){try{const grants=grantEffects(task,expandAccess(task,after),effectiveAccessSpec(task,after));allowedGrantClaim=matchPermissionClaims(permissionClaimRows(task,grants),direction?.fields?.permissionClaims)}catch{allowedGrantClaim=false}}
  const covered = [...new Map(obligations.filter((item) => touched(item.field) && (item.field!=="intent.access"||allowedGrantClaim) && matchesClaim(item, claims.get(item.field), after))
    .map((item) => [digestValue(item), item])).values()]
  // policy 在无默认时被规范化为删键；记录这一等价前提，之后若任务默认变化不能继续认领为继承。
  const expertPolicyClears = covered.filter((row) => row.field.startsWith("intent.expertReview.stages.") && row.value === null && claims.get(row.field) === "policy").map((row) => row.field)
  const hasQuote = Boolean(covered.length || direction?.quote)
  const related = []
  let relatedContext = null
  if (direction?.quote) {
    // 相关性不是直接授权。完整数组认领在删除/改序时是整槽授权，但对保留项的
    // 无变更补充按具体条目关联，不能因另一项新增/机械范围准备而丢失原话。
    const current = intakeBusinessFields(after)
    for (const [field, value] of current) {
      if (!claims.has(field)) continue
      const claim = claims.get(field)
      if (Array.isArray(value) && Array.isArray(claim)) {
        const wholeChange = sameValue(claim, value) && localObligations.some((row) => row.field === field && Object.hasOwn(row, "value"))
        if (sameValue(claim, value) && (!value.length || wholeChange)) related.push({ field, value })
        // 实际删除/改序的整槽认领不证明原话还关联每个未变项；新增项仍可独立关联。
        const previous = wholeChange ? changes.find((row) => row.field === field)?.from : null
        for (const item of value) if ((!Array.isArray(previous) || !previous.some((v) => sameValue(v, item))) && matchesClaim({ field, item }, claim, after)) related.push({ field, item })
      } else if (matchesClaim({ field, value }, claim, after)) related.push({ field, value })
    }
    for (const change of changes) {
      if (related.some((row) => row.field === change.field) || !touched(change.field) || claims.size && !claims.has(change.field)) continue
      const added = Array.isArray(change.to) ? change.to.filter((item) => !Array.isArray(change.from) || !change.from.some((v) => sameValue(v, item))) : []
      if (added.length) related.push(...added.map((item) => ({ field: change.field, item })))
      else related.push({ field: change.field, value: change.to })
    }
    if (!related.length && !changes.length) {
      // 未指向具体条款的真实补充只作为登记时的业务文本/包义务上下文，要求这些锚均持续；
      // 不凭自由文本猜某一项，也不让缺省范围、选模或独立新增使证据立即失效。旧义务撤回后
      // 无法证明该无指向原话仍相关，保守停止投递（可由 Lead 精确关联来源或实际 gap 答复）。
      // 从实际计划 ID 生成与 intakeBusinessFields 一致的键，不靠模式猜测包字段。
      const textFields = new Set(["intent.objective", ...Object.values(REPLACE_FIELDS), ...after.packages.map((pkg) => "packages[" + pkg.id + "].done")])
      relatedContext = [...current].filter(([field]) => textFields.has(field)).flatMap(([field, value]) =>
        Array.isArray(value) ? value.map((item) => ({ field, item })) : [{ field, value }])
    }
  }
  if (!changes.length) {
    if (!hasQuote) return null
    const last = task.journal.findLast((event) => event.type === "intent-prepared" && (event.detail?.changes?.length || event.detail?.quote === direction?.quote))?.detail
    if (last?.fingerprint === digestValue(after) && last.quote === direction?.quote && sameValue(last.covered, covered) && sameValue(last.expertPolicyClears ?? [], expertPolicyClears) &&
        (sameValue(last.related ?? [], related) && sameValue(last.relatedContext ?? null, relatedContext))) return null
  }
  return { type: "intent-prepared", detail: { beforeFingerprint: before ? digestValue(before) : null, fingerprint: digestValue(after), changes,
    ...(hasQuote ? { quote: direction.quote, covered, related, ...(relatedContext ? { relatedContext } : {}), proof: { mode: "caller-reported" }, ...(expertPolicyClears.length ? { expertPolicyClears } : {}) } : {}) } }
}



function directIntentEligibility(task, snapshot, staged = []) {
  const base = latestConfirmedIntake(task)
  const journal = [...task.journal, ...staged.map((e, i) => ({ ...e, seq: task.journal.length + i + 1 }))]
  const prepares = journal.filter((e) => e.seq > (base?.seq ?? 0) && e.type === "intent-prepared" && Array.isArray(e.detail?.changes))
  const obligations = directObligations(base, snapshot, prepares)

  const sources = [], missing = []
  for (const change of obligations) {
    const verified = preparedIntentSource(latestPreparationFor(prepares, change), change, journal, snapshot)
    if (verified) sources.push(verified)
    else missing.push(change)
  }
  const gaps = snapshot.intent.gaps.filter((gap) => typeof gap.answer !== "string" || !gap.answer.trim())
  return { base, missing, gaps, sources, changes: obligations, eligible: !base?.unavailable && !missing.length && !gaps.length && sources.length > 0 }
}

function intentAuthorizationEvent(snapshot, eligibility) {
  return { type: "intent-authorized", detail: { proof: { mode: "caller-reported" }, beforeFingerprint: eligibility.base?.fingerprint ?? null,
    fingerprint: digestValue(snapshot), snapshot, changes: eligibility.changes, sources: eligibility.sources } }
}

function authorizationBinding(accepted) {
  if (!accepted || accepted.unavailable) return null
  const { fingerprint, snapshot } = accepted
  return accepted.direct ? { mode: "direct-intent", seq: accepted.seq, fingerprint, snapshot }
    : { mode: "confirmed-intake", decisionId: accepted.decisionId, fingerprint, snapshot }
}

function matchesAuthorization(task, fingerprint, binding) {
  const accepted = currentConfirmedIntake(task)
  return accepted?.fingerprint === fingerprint && sameValue(authorizationBinding(accepted), binding)
}

// 候选确认按恢复卡 ID 单独查询，不能替换当前意图确认，也不能被其他候选重用。
function candidateConfirmedIntake(task, recoveryId) {
  const issued = task.journal.filter((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE && event.detail?.recoveryAuthorization?.decisionId === recoveryId).at(-1)?.detail
  const accepted = acceptedIntakeFor(task, issued)
  const snapshot = accepted?.intakeSnapshot
  if (!snapshot || typeof snapshot !== "object" || digestValue(snapshot) !== accepted.intakeFingerprint || issued.intakeFingerprint !== accepted.intakeFingerprint) return null
  return { decisionId: accepted.decisionId, fingerprint: accepted.intakeFingerprint, snapshot }
}

// 差异与签名使用同一个完整快照；数组保序并区分增删，包按 ID 比较字段。
function intakeDiff(previous, current, base) {
  const changes = []
  let unchangedCount = 0
  const leafCount = (value) => {
    if (value && typeof value === "object") {
      const children = Array.isArray(value) ? value : Object.values(value)
      return children.length ? children.reduce((sum, item) => sum + leafCount(item), 0) : 1
    }
    return 1
  }
  const emit = (pathName, kind, before, after) => changes.push({ path: pathName, kind, ...(kind === "added" ? {} : { before }), ...(kind === "removed" ? {} : { after }) })
  const walk = (before, after, location) => {
    if (["intent.expertReview", "intent.expertReview.stages", "writableByStage", "scope.stageOutputs"].includes(location)) {
      for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) walk(before?.[key], after?.[key], location + "." + key)
      return
    }
    if (before === undefined) return emit(location, "added", before, after)
    if (after === undefined) return emit(location, "removed", before, after)
    if (digestValue(before) === digestValue(after)) { unchangedCount += leafCount(before); return }
    if (/^roles\.(owner|challenger|expert)$|^packages\[[^\]]+\]\.model$|^intent\.gaps\[\d+\]$|^scope\.completion$/.test(location)) return emit(location, "modified", before, after)
    if (location === "packages" && Array.isArray(before) && Array.isArray(after)) {
      const oldIds = before.map((pkg) => pkg.id), newIds = after.map((pkg) => pkg.id)
      if (digestValue(oldIds) !== digestValue(newIds)) emit("packages.$order", "modified", oldIds, newIds)
      const oldById = new Map(before.map((pkg) => [pkg.id, pkg]))
      const newById = new Map(after.map((pkg) => [pkg.id, pkg]))
      for (const id of new Set([...oldIds, ...newIds])) walk(oldById.get(id), newById.get(id), "packages[" + id + "]")
      return
    }
    if(clauseField(location)&&clauseList(before)&&clauseList(after)){
      const oldIds=before.map(c=>c.id),newIds=after.map(c=>c.id),retained=oldIds.filter(id=>newIds.includes(id));
      if(!sameValue(retained,newIds.filter(id=>oldIds.includes(id))))return emit(location,"modified",before,after)
      before.forEach((row,i)=>{if(!newIds.includes(row.id))emit(location+"["+i+"]","removed",row,undefined)});after.forEach((row,i)=>{if(!oldIds.includes(row.id))emit(location+"["+i+"]","added",undefined,row)});return
    }
    if (Array.isArray(before) && Array.isArray(after)) {
      // 用公共子序列区分插入/删除与位置移动，避免把删掉首项误报成修改其余项。
      // 极大数组退化为整个字段的前后值，避免二次空间无限增长。
      if (before.length * after.length > 100000) return emit(location, "modified", before, after)
      const oldKeys = before.map((item) => digestValue(item))
      const newKeys = after.map((item) => digestValue(item))
      const rows = Array.from({ length: before.length + 1 }, () => new Uint32Array(after.length + 1))
      for (let i = before.length - 1; i >= 0; i -= 1) for (let j = after.length - 1; j >= 0; j -= 1) {
        rows[i][j] = oldKeys[i] === newKeys[j] ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1])
      }
      let i = 0, j = 0, removed = [], added = []
      const flush = () => {
        const pairs = Math.min(removed.length, added.length)
        for (let n = 0; n < pairs; n += 1) walk(removed[n].value, added[n].value, location + "[" + added[n].index + "]")
        for (const item of removed.slice(pairs)) walk(item.value, undefined, location + "[" + item.index + "]")
        for (const item of added.slice(pairs)) walk(undefined, item.value, location + "[" + item.index + "]")
        removed = []; added = []
      }
      while (i < before.length || j < after.length) {
        if (i < before.length && j < after.length && oldKeys[i] === newKeys[j]) {
          flush(); walk(before[i], after[j], location + "[" + j + "]"); i += 1; j += 1
        } else if (i < before.length && (j === after.length || rows[i + 1][j] >= rows[i][j + 1])) {
          removed.push({ index: i, value: before[i] }); i += 1
        } else {
          added.push({ index: j, value: after[j] }); j += 1
        }
      }
      flush()
      return
    }
    if (before && after && typeof before === "object" && typeof after === "object" && !Array.isArray(before) && !Array.isArray(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) walk(before[key], after[key], location ? location + "." + key : key)
      return
    }
    emit(location, "modified", before, after)
  }
  walk(previous, current, "")
  return { baseDecisionId: base.decisionId, baseFingerprint: base.fingerprint, changes, unchangedFolded: true, unchangedCount }
}

function needsIntakeResign(task, fingerprint) {
  const pending = pendingDecisionsOf(task).open.find((card) => card.kind === "intent" && !card.detail.recoveryAuthorization)?.detail
  if (pending) return pending.intakeFingerprint !== fingerprint || Boolean(confirmationProblem(pending))
  const base = latestConfirmedIntake(task)
  if (base) return base.unavailable || base.fingerprint !== fingerprint || !currentConfirmedIntake(task)
  return task.journal.some((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE && !event.detail?.recoveryAuthorization)
}

function readyToSignIntake(task, roles) {
  try { assertCompleteIntake(task, roles); return true } catch (error) {
    if (["INTAKE_RAW_REQUIRED", "INTAKE_ROLES_UNRESOLVED", "DISPATCH_INPUT_REQUIRED"].includes(error.code)) return false
    throw error
  }
}

async function intakeState(task) {
  checkIntakeFacts(task)
  const registry = await readRegistry(task)
  const normalized = normalizeRoleEntries(registry.roles)
  const snapshot = intakeSnapshot({ task, roles: normalized.roles, packages: task.packages })
  return { registry, roles: normalized.roles, invalid: normalized.invalid, snapshot, fingerprint: digestValue(snapshot) }
}

// 确认卡只投影已知业务字段，不在 Runtime 排版正文，也不把中文值作为授权指纹。
const STAGE_NAMES = { SPEC: "规格说明", "SPEC 审查": "规格审查", E2E: "端到端验收" }
const OUTPUT_NAMES = {
  "research-report": "需求调研报告", design: "方案文档", "design-review": "方案审查报告", spec: "规格说明", "spec-review": "规格审查报告",
  source: "源码", "test-code": "测试代码", "test-result": "测试结果", "test-scope": "测试范围说明", "code-review": "代码审查报告",
  "e2e-result": "端到端验收结果", "delivery-report": "交付报告", "e2e-design": "端到端验收方案", "e2e-fixtures": "端到端验收夹具", doc: "文档", misc: "其他产出",
  // 别名保留原 kind 括注，避免首卡或原→新差异把不同登记类型显示为同一值；标准中文名不变。
  // 仅投影显示，不改写实际 kind、授权范围或门禁匹配。
  src: "源码（src）", code: "源码（code）", docs: "文档（docs）",
  resource: "配置或资源（resource）", resources: "配置或资源（resources）", config: "配置或资源（config）", configs: "配置或资源（configs）",
  test: "测试代码（test）", tests: "测试代码（tests）", "unit-test": "测试代码（unit-test）", "unit-tests": "测试代码（unit-tests）",
}
const ROLE_NAMES = { owner: "主责", challenger: "独立评审", expert: "技术裁决" }
const EXPERT_SETTINGS = { policy: "从策略", require: "要求裁决", skip: "跳过裁决" }
const FIELD_LABELS = { checkScopeChanges:"逐项检查义务调整",access:"权限预设与单项",routeRequests:"实际路线指定", waivers: "本次明确不要求", objective: "目标", rawRequirement: "原始需求", constraints: "约束", exclusions: "排除事项", acceptance: "验收", notes: "范围补充", gaps: "待对齐问题", entry: "入口阶段", completion: "结束方式", outputs: "预期产出", firstWritable: "首派可写范围", writable: "可写范围", done: "完成标准", dependsOn: "依赖", model: "模型" }
const INTERNAL_MODEL_NOTICE = "选模设置已调整，当前列出的分工和模型不变；仍须确认当前卡。"

function stageName(workflow, id) {
  const label = workflow.stages.find((s) => s.id === id)?.label
  return Object.hasOwn(STAGE_NAMES, label) ? STAGE_NAMES[label] : typeof label === "string" && label.trim() ? label : "阶段名称未配置"
}

function outputName(key, index = 0) {
  return Object.hasOwn(OUTPUT_NAMES, key) ? OUTPUT_NAMES[key] : "第 " + (Number.isFinite(index) ? index + 1 : 1) + " 项产出暂未配置中文名称"
}

function completionName(workflow, completion) {
  return completion?.mode === "through-stage" ? "完成" + stageName(workflow, completion.stage) + "后验收" : completion?.mode === "workflow" ? "走完整研发流程" : "结束方式未配置，需核对"
}

function modelFacts(ref) {
  const effortNames = { minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "更高", max: "最高" }
  return { model: ref ? ref.provider + "/" + ref.modelName : null, effort: ref?.effort ? (Object.hasOwn(effortNames, ref.effort) ? effortNames[ref.effort] : "供应商设置：" + ref.effort) : "未设置" }
}

function writableFact(entry, index = 0) {
  if (entry === "none") return { path: null, output: "不授权写入" }
  const { path, artifactKind } = typeof entry === "string" ? parseWritableEntry(entry) : entry
  return { path, output: outputName(artifactKind, index) }
}

function packageFacts(pkg) {
  return { id: pkg.id, ...modelFacts(pkg.model), writable: pkg.writable.map(writableFact), done: pkg.done, dependsOn: pkg.dependsOn ?? [] }
}

function gapFacts(gap) {
  return { id: gap.id, question: gap.question, ...(gap.whyItMatters !== undefined ? { whyItMatters: gap.whyItMatters } : {}), ...(gap.proposedDefault !== undefined ? { proposedDefault: gap.proposedDefault } : {}), ...(typeof gap.answer === "string" && gap.answer.trim() ? { answer: gap.answer } : {}) }
}

function expertReviewFacts(review, workflow) {
  return { default: EXPERT_SETTINGS[review?.default ?? "policy"], stages: Object.entries(review?.stages ?? {}).map(([stage, setting]) => ({ stage: stageName(workflow, stage), setting: EXPERT_SETTINGS[setting] })) }
}

// 角色来源锚定实际记录及匹配的用户原话/回滚凭证，不能按模型同名反推默认档。
function roleSource(task, role, ref) {
  const event = task.journal.findLast((e) => e.type === "roles-initialized" && (!e.detail?.partial || e.detail?.roles?.some((c) => c.role === role)) || e.type === "role-models-changed" && e.detail?.changes?.some((c) => c.role === role))
  const entry = (event?.type === "roles-initialized" ? event.detail?.roles : event?.detail?.changes)?.find((c) => c.role === role)
  if (!entry || !sameValue(canonicalModelRef(entry.modelRef ?? entry.to), ref)) return "来源未记录"
  const field = "roles." + role
  const preparation = task.journal.findLast((e) => e.type === "intent-prepared" && e.seq >= event.seq && e.detail?.covered?.some((c) => c.field === field && matchesClaim({ field, value: ref }, c.value)))
  const covered = preparation?.detail.covered.find((c) => c.field === field && matchesClaim({ field, value: ref }, c.value))
  const proof = covered && preparedIntentSource(preparation, covered, task.journal)
  if (proof?.rollbackDecisionId) return "用户选择恢复原模型"
  if (proof?.quote) return "用户指定"
  if (event.type === "role-models-changed" && !entry.resolved) return "单独指定，来源未核实"
  if (entry.migratedFrom) return "沿用历史派发模型"
  const names = { junior: "基础档", senior: "进阶档", expert: "专家档" }
  const provenance = entry.tierProvenance ?? ""
  const parts = provenance.split(" + ")
  const scene = parts[0].match(/^scene\.([^.]+)\.(?:ownerTier|challengerTier)=(junior|senior|expert)$/)
  const defaultRole = parts[0].match(/^policy\.roles\.(?:owner|challenger|expert)=(junior|senior|expert)$/)
  const raised = parts.find((p) => p.startsWith("policy.riskTiers."))?.split("=").at(-1)
  const base = scene ? stageName(task.workflow, task.workflow.stages.find((s) => s.teamScene === scene[1])?.id) + "默认（" + names[scene[2]] + "）" : defaultRole ? "任务默认（" + names[defaultRole[1]] + "）" : null
  return raised && names[raised] ? (base ? base + "；" : "") + "按任务设置升至" + names[raised] : base ?? "来源未记录"
}

function contractFacts(task, snapshot) {
  const { workflow, policy } = task
  const intent = snapshot.intent
  const current = currentStageOf(task.journal, task.scope)
  const stageDef = workflow.stages.find((s) => s.id === current)
  const sp = scenePolicy(policy, stageDef.teamScene, { intent, stageId: current, stageDef })
  const override = intent.expertReview
  const roles = ROLE_KEYS.map((role) => {
    const ref = snapshot.roles[role]
    let source = roleSource(task, role, ref)
    if (role === "expert") {
      const setting = override?.stages?.[current]
      const where = setting === "policy" ? "本阶段回到策略默认" : setting ? "本阶段设置" : override?.default ? "任务设置" : "本阶段策略"
      source += "；拟按" + where + (sp.core ? "要求裁决" : "跳过裁决")
    }
    return { roleId:role,role: ROLE_NAMES[role], ...modelFacts(ref), source, state: role === "expert" && !sp.core ? "未启用" : ref ? "启用" : "未解析" }
  })
  const scope = snapshot.scope ?? { entry: task.scope.entry, completion: task.scope.completion, outputs: workflow.stages.find((s) => s.id === task.scope.entry)?.outputs ?? [] }
  return {
    objective: intent.objective, constraints: intent.constraints, exclusions: intent.exclusions,
    ...(newSemantics(intent) ? { waivers: intent.waivers } : {}),
    scope: { entry: stageName(workflow, scope.entry), completion: completionName(workflow, scope.completion), outputs: scope.outputs.map(outputName), notes: intent.scope.notes ?? [],
      ...(scope.stageOutputs ? { stageOutputs: Object.entries(scope.stageOutputs).map(([stage, outputs]) => ({ stage: stageName(workflow, stage), outputs: outputs.map(outputName) })) } : {}),
      ...(intent.scope.entry != null && intent.scope.entry !== scope.entry ? { declaredEntry: stageName(workflow, intent.scope.entry) } : {}),
      ...(intent.scope.outputs != null && !sameValue(intent.scope.outputs, scope.outputs) ? { declaredOutputs: intent.scope.outputs.map(outputName) } : {}) },
    access:intent.access,routeRequests:intent.routeRequests??[],checkScopeChanges:intent.checkScopeChanges??[],
    acceptance: intent.acceptance, roles, packages: snapshot.packages.map(packageFacts),
    ...(!snapshot.packages.length ? { singleOwner: { writable: (snapshot.firstWritable ?? []).map(writableFact), ...(
      snapshot.writableByStage ? { stageWritables: Object.entries(snapshot.writableByStage).map(([stage, writable]) => ({ stage: stageName(workflow, stage), writable: writable.map(writableFact) })) } : {}) } } : {}),
    ...(override ? { expertReview: expertReviewFacts(override, workflow) } : {}),
    rawRequirement: intent.rawRequirement,
  }
}

// 比较结果仍来自原快照；只把本产品理解的字段映射成自足中文事实。
function fieldProjection(field, value, workflow, snapshot) {
  const order = field === "packages.$order"
  if (order) return { label: "分包顺序", value }
  const pkg = field.match(/^packages\[([^\]]+)\](?:\.(.*))?$/)
  if (pkg && !pkg[2]) return { label: "包 " + pkg[1], value: value == null ? null : packageFacts(value) }
  if (field.startsWith("roles.")) return Object.hasOwn(ROLE_NAMES, field.slice(6)) ? { label: ROLE_NAMES[field.slice(6)] + "模型", value: modelFacts(value) } : null
  if (field === "intent.risk") return { label: "选模设置", value: "选模设置发生变化，核对本卡实际模型及分工。" }
  if (expertField(field)) {
    const stage = field.startsWith("intent.expertReview.stages.") ? field.slice("intent.expertReview.stages.".length) : null
    return { label: stage ? stageName(workflow, stage) + " · 技术裁决设置" : "任务默认技术裁决设置", value: value == null ? (stage ? "继承任务设置" : "从策略") : EXPERT_SETTINGS[value] }
  }
  if (field.startsWith("scope.stageOutputs.")) {
    const match = field.slice("scope.stageOutputs.".length).match(/^([^\[]+)(?:\[(\d+)\])?$/)
    if (!match) return null
    return { label: stageName(workflow, match[1]) + " · 预期产出" + (match[2] == null ? "" : "第 " + (Number(match[2]) + 1) + " 项"), value: value == null ? null : Array.isArray(value) ? value.map(outputName) : outputName(value, Number(match[2])) }
  }
  if (field.startsWith("writableByStage.")) {
    const match = field.slice("writableByStage.".length).match(/^([^\[]+)(?:\[(\d+)\])?$/)
    if (!match) return null
    return { label: stageName(workflow, match[1]) + " · 可写范围" + (match[2] == null ? "" : "第 " + (Number(match[2]) + 1) + " 项"), value: value == null ? null : Array.isArray(value) ? value.map(writableFact) : writableFact(value, Number(match[2])) }
  }
  const key = (pkg ? pkg[2] : field.split(".").at(-1))?.match(/^([^\[]+)(?:\[(\d+)\])?$/)
  if (!key || !Object.hasOwn(FIELD_LABELS, key[1])) return null
  const [, name, index] = key
  const label = (pkg ? "包 " + pkg[1] + " · " : "") + FIELD_LABELS[name] + (index == null ? "" : "第 " + (Number(index) + 1) + " 项")
  if (value == null) return { label, value }
  if (["writable", "firstWritable"].includes(name)) value = Array.isArray(value) ? value.map(writableFact) : writableFact(value, Number(index))
  else if (name === "gaps") value = Array.isArray(value) ? value.map(gapFacts) : gapFacts(value)
  else if (name === "model") value = modelFacts(value)
  else if (name === "entry") value = stageName(workflow, value)
  else if (name === "completion") value = completionName(workflow, value)
  else if (name === "outputs") value = Array.isArray(value) ? value.map(outputName) : outputName(value, Number(index))
  return { label, value }
}

function changeCovered(change, sources) {
  // 整包移出由实际包集合授权，而不是再认领已移出的各字段。
  if (/^packages\[[^\]]+\]$/.test(change.path) && change.kind === "removed") return sources.some(({ change: c }) => c.field === "packages.$order")
  return sources.some(({ change: c }) => Object.hasOwn(c, "item")
    ? change.kind === "added" && change.path.startsWith(c.field + "[") && sameValue(change.after, c.item)
    : change.path === c.field || change.path.startsWith(c.field + "[") || change.path.startsWith(c.field + "."))
}

function currentIntentNotes(task,snapshot,staged=[]){return currentContractNotes(task,snapshot,staged)}

function currentContractNotes(task, snapshot, staged) {
  const journal = [...task.journal, ...staged.map((e, i) => ({ ...e, seq: task.journal.length + i + 1 }))]
  const prepares = journal.filter((e) => e.type === "intent-prepared" && Array.isArray(e.detail?.changes))
  const confirmed = confirmedIntakeHistory(task).filter((b) => b.snapshot).map((b) => ({ ...b, fields: intakeBusinessFields(b.snapshot) }))
  const current = intakeBusinessFields(snapshot)
  const matches = (row, fields, snap) => matchesClaim(row, fields.get(row.field) ?? null, snap)
  const changesByField = new Map()
  for (const event of prepares) for (const change of event.detail.changes) {
    if (!changesByField.has(change.field)) changesByField.set(change.field, [])
    changesByField.get(change.field).push({ seq: event.seq, value: change.to })
  }
  // 授权需要最新认领（latestPreparationFor），证据则只要求关联值持续成立。
  // 后续同值认领和保留项仍相关；任一次实际移出/改写都切断旧来源（包括未授权准备与已提交恢复候选）。
  const continuous = (row, seq) => recordObject(row) && typeof row.field === "string" && (Object.hasOwn(row, "item") || Object.hasOwn(row, "value")) &&
    matches(row, current, snapshot) && !(changesByField.get(row.field) ?? []).some((change) => change.seq > seq && !matchesClaim(row, change.value, snapshot)) &&
    !confirmed.some((b) => b.seq > seq && !matches(row, b.fields, b.snapshot))
  const notes = []
  for (const event of prepares) {
    const d = event.detail
    if (d.proof?.mode !== "caller-reported" || typeof d.quote !== "string" || !d.quote.trim() || d.quote === snapshot.intent.rawRequirement) continue
    // 认领与证据相关性各自计算。对尚未覆盖但最终经卡批准的变化也保留真实补充。
    const related = [...(d.covered ?? []).filter((row) => preparedIntentSource(event, row, journal, snapshot))]
    related.push(...(Array.isArray(d.related) ? d.related : []))
    for (const { field, from, to } of Array.isArray(d.related) ? [] : d.changes) {
      if (Array.isArray(to)) {
        const added = to.filter((item) => !Array.isArray(from) || !from.some((v) => sameValue(item, v)))
        if (added.length) related.push(...added.map((item) => ({ field, item })))
        // 删除、改序、清空的来源按完整值关联，不因仍有未变项而误认当前。
        else related.push({ field, value: to })
      } else related.push({ field, value: to })
    }
    const stillRelated = related.some((row) => continuous(row, event.seq))
    const contextRelated = Array.isArray(d.relatedContext) && d.relatedContext.length > 0 && d.relatedContext.every((row) => continuous(row, event.seq))
    // 不给已有无上下文记录猜补锚点：旧形状仍仅在原完整快照可核时展示。
    const sourceOnly = !related.length && d.relatedContext === undefined && d.changes.length === 0 && d.fingerprint === digestValue(snapshot) && !prepares.some((e) => e.seq > event.seq && e.detail.changes.length) && !confirmed.some((b) => b.seq > event.seq && b.fingerprint !== d.fingerprint)
    if (stillRelated || contextRelated || sourceOnly) notes.push(d.quote)
  }
  // 包资源事实直接记录用户原话和实际差异，不再透过候选整表的准备事件保留来源。
  for(const e of journal){
    const source=e.type==='package-resources-committed'?e.detail.source:null
    if(source?.kind!=='caller-reported'||typeof source.quote!=='string'||!source.quote.trim())continue
    const rows=[]
    for(const c of e.detail.delta.changes){
      if(!c.after)continue
      for(const k of ['done','model','writable','dependsOn'])if(!sameValue(c.before?.[k],c.after[k]))rows.push({field:'packages['+c.id+'].'+k,value:c.after[k]})
    }
    if(rows.some(row=>continuous(row,e.seq)))notes.push(source.quote)
  }
  return [...new Set(notes)]
}


function intakeFacts(task, snapshot, eligibility, recoveryAuthorization, candidateEvidence = []) {
  const { base, missing, gaps, sources } = eligibility
  const contract = contractFacts(task, snapshot)
  const userNotes = currentIntentNotes(task, snapshot, candidateEvidence)
  if (userNotes.length) contract.userNotes = userNotes
  const facts = { title: recoveryAuthorization ? "候选计划确认" : "任务意图确认", stage: stageName(task.workflow, currentStageOf(task.journal, task.scope)), contract,
    gaps: gaps.map(gapFacts), answeredGaps: snapshot.intent.gaps.filter((gap) => !gaps.includes(gap)).map(gapFacts), missing: [] }
  const binding = {}
  if (base?.unavailable) facts.baselineNotice = { code:"unavailable",status: "基准不可核验", message: "此前授权缺少可核验基准，本卡完整展示，请重新确认以建立新基准。" }
  else if (base?.snapshot && base.direct) {
    binding.effectiveBase = { seq: base.seq, fingerprint: base.fingerprint }
    if (!base.decisionId) facts.baselineNotice = { code:"direct",status: "此前已按明确方向登记", message: "已登记的范围不重问；本卡完整展示当前合同，只决定本次待核对内容。" }
  }
  let unmapped = Object.keys(snapshot.intent.scope).some((key) => !["entry", "outputs", "notes"].includes(key))
  for (const obligation of missing) {
    const item = Object.hasOwn(obligation, "item")
    const raw = item ? obligation.item : obligation.value
    const actual = intakeBusinessFields(snapshot).get(obligation.field)
    const index = item && Array.isArray(actual) ? actual.findIndex((v) => sameValue(v, raw)) : -1
    const projected = fieldProjection(obligation.field + (index >= 0 ? "[" + index + "]" : ""), raw, task.workflow, snapshot)
    if (!projected) { unmapped = true; facts.missing.push({ field:obligation.field,unmapped:true,label: "有未能可靠直译的补全项", value: "须核实其实际含义后再确认。" }); continue }
    facts.missing.push({ field:obligation.field,...(item?{itemRef:raw?.id??index}:{}),label: projected.label, value: projected.value })
  }
  if (base?.decisionId && !base.unavailable) {
    const diff = intakeDiff(base.snapshot, snapshot, base)
    // 这三种有明确结构和完整值界的合同槽以业务值比较；递归展开内部字段会把真实权限变更误判为不可展示。
    const oldFields=intakeBusinessFields(base.snapshot),newFields=intakeBusinessFields(snapshot),structured=["intent.access","intent.routeRequests","intent.checkScopeChanges"]
    diff.changes=diff.changes.filter(c=>!structured.some(field=>c.path===field||c.path.startsWith(field+".")||c.path.startsWith(field+"[")))
    for(const field of structured){
      const before=oldFields.get(field),after=newFields.get(field)
      if(!sameValue(before,after))diff.changes.push({path:field,kind:before===undefined?"added":after===undefined?"removed":"modified",before,after})
    }
    const changes = []
    const modelRows = (snap) => [...ROLE_KEYS.map((role) => modelFacts(snap.roles[role])), ...snap.packages.map((pkg) => ({ id: pkg.id, ...modelFacts(pkg.model) }))]
    const modelsUnchanged = sameValue(modelRows(base.snapshot), modelRows(snapshot))
    // 整个数组首次在场或长数组退化为整体差异时，按原逐项义务拆开；移除/重排的整组义务仍保持整体。
    const rawChanges = diff.changes.flatMap((change) => {
      if (change.before != null && !Array.isArray(change.before) || !Array.isArray(change.after) || change.path === "packages.$order") return [change]
      const items = eligibility.changes.filter((row) => row.field === change.path)
      if (!items.length || items.some((row) => !Object.hasOwn(row, "item"))) return [change]
      return items.map(({ item }) => ({ path: change.path + "[" + change.after.findIndex((v) => sameValue(item, v)) + "]", kind: "added", after: item }))
    })
    for (const change of rawChanges) {
      const previous = fieldProjection(change.path, change.before, task.workflow, snapshot)
      const current = fieldProjection(change.path, change.after, task.workflow, snapshot)
      if (!previous || !current) { unmapped = true; continue }
      const addedPackage = change.kind === "added" && change.path.match(/^packages\[([^\]]+)\]$/)
      if (addedPackage) {
        const obligations = eligibility.changes.filter((row) => row.field === "packages.$order" || row.field.startsWith(change.path + "."))
        const covered = (item) => sources.some(({ change }) => sameValue(change, item))
        const coveredCount = obligations.filter(covered).length
        if (coveredCount === obligations.length && obligations.length) {
          changes.push({ field:change.path.replace(/\[\d+\]$/,""),...(change.path.match(/\[(\d+)\]$/)?{itemRef:change.after?.id??change.before?.id??Number(change.path.match(/\[(\d+)\]$/)[1])}:{}),label: current.label, operation: "新增", current: current.value, coverage: "已有明确授权" })
          continue
        }
        if (coveredCount) {
          const orderCovered = obligations.some((row) => row.field === "packages.$order" && covered(row))
          changes.push({ label: current.label, operation: "新增", current: { id: addedPackage[1] }, coverage: orderCovered ? "已有明确授权" : "待确认" })
          for (const key of ["model", "writable", "done", "dependsOn"]) {
            const field = change.path + "." + key
            const items = obligations.filter((row) => row.field === field)
            if (items.some(covered) && items.some((row) => !covered(row))) {
              for (const row of items) {
                const item = fieldProjection(field + "[" + change.after[key].findIndex((v) => sameValue(v, row.item)) + "]", row.item, task.workflow, snapshot)
                changes.push({ field,label: item.label, operation: "新增", current: item.value, coverage: covered(row) ? "已有明确授权" : "待确认" })
              }
            } else {
              const item = fieldProjection(field, change.after[key], task.workflow, snapshot)
              changes.push({ field,label: item.label, operation: "新增", current: item.value, coverage: items.every(covered) ? "已有明确授权" : "待确认" })
            }
          }
          continue
        }
      }
      const invisibleModelChange = change.path === "intent.risk" || (change.path.startsWith("roles.") || change.path.endsWith(".model")) && sameValue(previous.value, current.value)
      const coverage = changeCovered(change, sources) ? "已有明确授权" : "待确认"
      if (invisibleModelChange) {
        changes.push({ field:change.path.replace(/\[\d+\]$/,""),...(change.path.match(/\[(\d+)\]$/)?{itemRef:change.after?.id??change.before?.id??Number(change.path.match(/\[(\d+)\]$/)[1])}:{}),label: "选模设置", operation: "修改", current: modelsUnchanged ? INTERNAL_MODEL_NOTICE : "选模设置已调整；实际模型及分工的变化见本卡对应条目。", coverage })
        continue
      }
      changes.push({ field:change.path.replace(/\[\d+\]$/,""),...(change.path.match(/\[(\d+)\]$/)?{itemRef:change.after?.id??change.before?.id??Number(change.path.match(/\[(\d+)\]$/)[1])}:{}),label: current.label, operation: { added: "新增", removed: "移除", modified: "修改" }[change.kind], ...(change.kind !== "added" ? { previous: previous.value } : {}), ...(change.kind !== "removed" || expertField(change.path) ? { current: current.value } : {}), coverage })
    }
    if (!unmapped) {
      binding.baseDecisionId = base.decisionId
      binding.baseFingerprint = base.direct ? base.cardFingerprint : base.fingerprint
      facts.diff = { basis: base.direct ? "最近一次已确认的范围（含其后已登记的用户补充）" : "最近一次已确认的范围", changes, unchangedFolded: true,
        ...(!changes.length ? { notice: "没有可见变更，原批准已失效，仍须确认当前卡。" } : {}) }
      if (!recoveryAuthorization) facts.title = "任务意图变更确认"
    }
  }
  if (unmapped) facts.mappingNotice = "有业务字段未能可靠表达；请核对并澄清完整事实，暂不作肯定答复。"
  if (recoveryAuthorization) binding.recoveryAuthorization = recoveryAuthorization
  return { facts, binding }
}

function assertUniqueCards(task) {
  if (duplicateIssuedIds(task.journal).length) throw fail("STATE_CORRUPT", "决定卡账本存在重复签发的同 ID 记录，请先核对原记录，不猜测答复或重签。")
}

async function signIntakeApproval({ task, workflow, roles, details, recoveryAuthorization = null, candidateEvidence = [] }) {
  assertUniqueCards(task)
  assertCompleteIntake(task, roles)
  const snapshot = intakeSnapshot({ task, roles, packages: task.packages })
  const fingerprint = digestValue(snapshot)
  const usedIds = new Set(task.journal.filter((event) => event.type === "decision-issued").map((event) => event.detail?.decisionId))
  let decisionId
  do { decisionId = "intake-" + randomBytes(3).toString("hex") } while (usedIds.has(decisionId))
  const pendingIntakes = pendingDecisionsOf({ journal: task.journal }).open.filter((card) => card.detail.gateId === INTAKE_GATE)
  const events = []
  // 多卡时只替换意图卡；刷新等其他卡保留并按自己的绑定重新核验。
  for (const card of pendingIntakes) {
    const problem = confirmationProblem(card.detail)
    if (problem && !problem.replaceable) throw fail("STATE_CORRUPT", problem.message)
    events.push({ type: "decided", detail: { decisionId: card.detail.decisionId, disposition:"superseded", reason: "意图、角色模型或包模型已变化，按新配置重签确认卡" } })
  }
  const unresolved = details.filter((detail) => requiredRolesForTask(task, { useProposed: true }).includes(detail.role) && !detail.modelRef)
  const eligibility = directIntentEligibility(task, snapshot, candidateEvidence)
  const { facts, binding } = intakeFacts(task, snapshot, eligibility, recoveryAuthorization, candidateEvidence)
  const choices = []
  let number = 0
  if (!unresolved.length && !facts.mappingNotice) choices.push({ n: ++number, label: recoveryAuthorization ? "确认候选计划" : "确认开始",
    desc: recoveryAuthorization ? "仅授权候选计划，不解除受阻或派发" : facts.baselineNotice?.code === "direct" ? "确认本次待核对项，已登记内容不重复批准；按绑定的完整当前合同执行" : "按本卡绑定的完整当前合同执行", grant: "accept-intake" })
  choices.push({ n: ++number, label: "我先修改", desc: recoveryAuthorization ? "关闭本次候选确认，未授权候选计划" : "修订后再确认，不登记批准", grant: "revise-intake" })
  choices.push({ n: ++number, label: "终止任务", desc: "以部分完成结束，不启动本次工作；归档另按原流程处理", grant: "stop-task" })
  const detail = { decisionId, kind: "intent", gateId: INTAKE_GATE, stage: currentStageOf(task.journal, task.scope), choices, intakeFingerprint: fingerprint, intakeSnapshot: snapshot,
    binding, ...(recoveryAuthorization ? { recoveryAuthorization } : {}), ...(protectedIntake(task.scope?.intakeVersion) ? { intakeVersion: task.scope.intakeVersion } : {}) }
  facts.successors=validateSuccessors(task,snapshot)
  detail.grantItems=expandAccess(task,snapshot)
  const prior=latestConfirmedIntake(task)
  if(prior?.snapshot){const grants=grantEffects(task,detail.grantItems,effectiveAccessSpec(task,snapshot));facts.permissions=detail.grantItems.filter(row=>!grants.add.some(a=>sameValue(a,row)));facts.permissionClaims=permissionClaimRows(task,grants)}else facts.permissions=detail.grantItems
  facts.humanConfirmations="工作权限不代表验收；没有明确签发委派的验收门仅由 Human 实际答复。"
  freezeConfirmationFacts(detail, facts)
  events.push({ type: "decision-issued", detail })
  await appendEventsUnlocked(task, events)
  return { ...cardOf({ detail }), ...(unresolved.length ? { code: "INTAKE_ROLES_UNRESOLVED", unresolved: unresolved.map((detail) => detail.role) } : {}) }
}

// 派发前的确认门：只在"本任务签发过确认卡"时生效（旧任务不补卡、不静止，§3.4.5）。
// 已确认指纹与当前稳定投影不一致（意图/roles/packages 变化）→ 作废旧卡并重签，停止派发。
async function authorizePreparedIntake(task, info) {
  const pending = pendingDecisionsOf(task).open.filter((c) => c.kind === "intent" && !c.detail.recoveryAuthorization)
  assertUniqueCards(task)
  for (const { detail } of pending) {
    const problem = confirmationProblem(detail)
    if (problem && !problem.replaceable) throw fail("STATE_CORRUPT", problem.message)
    if (problem) return null
  }
  const eligibility = directIntentEligibility(task, info.snapshot)
  if (!eligibility.eligible) return null
  await guardExecutionChange(task, eligibility.base?.snapshot, info.snapshot, { committing: true })
  const events = pending.map(({ detail }) => ({ type: "decided", detail: { decisionId: detail.decisionId, disposition:"superseded", reason: "用户明确方向已覆盖实际意图；未代答原卡。" } }))
  await appendEventsUnlocked(task, [...events, intentAuthorizationEvent(info.snapshot, eligibility)])
  return { next: "dispatch", authorization: { mode: "caller-reported", seq: task.journal.at(-1).seq, fingerprint: info.fingerprint }, note: "用户明确方向已按实际值登记；各独立待决卡仍须按原卡答复。" }
}

async function reconcilePreparedIntake(task) {
  const base = latestConfirmedIntake(task)
  const issued = task.journal.some((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE)
  if (!base && !issued) return null // 首次推进才冻结完整首派合同。
  const info = await intakeState(task)
  if (!readyToSignIntake(task, info.roles)) return null
  return authorizePreparedIntake(task, info)
}

async function intakeGateCard({ task, workflow, state, projectRoot }) {
  const issued = task.journal.some((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE && effectiveIntakeIssued(task, event.detail))
  if (!issued && !latestConfirmedIntake(task) && !protectedIntake(task.scope?.intakeVersion) && !task.scope.firstWritable && !task.scope.writableByStage) return null
  const open = pendingDecisionsOf(task).open
  const pending = open.find((c) => c.kind === "intent" && !c.detail.recoveryAuthorization)?.detail
  if (!pending && open.length) return null
  const problem = pending && confirmationProblem(pending)
  if (problem && !problem.replaceable) throw fail("STATE_CORRUPT", problem.message)
  const stateInfo = await intakeState(task)
  assertCompleteIntake(task, stateInfo.roles)
  if (pending?.recoveryAuthorization) return null // 仅其恢复卡可消费候选计划。
  const accepted = currentConfirmedIntake(task)
  const accessReady=task.journal.some(e=>e.type==="access-set"&&e.detail.stageEntrySeq===stageEntrySeqOf(task.journal))
  if (!pending && accepted?.fingerprint === stateInfo.fingerprint && accessReady) return null
  if (!problem && await authorizePreparedIntake(task, stateInfo)) return null
  if (!problem && pending?.intakeFingerprint === stateInfo.fingerprint) return confirmationReceipt(projectRoot, task, pending)
  const details = roleDetailsForCard(task, stateInfo.roles, stateInfo.invalid)
  const card = await signIntakeApproval({ task, workflow, roles: stateInfo.roles, details, profile: profileOf(task), source: "role-registry" })
  return {
    ...await confirmationReceipt(projectRoot, task, issuedDetail(task, card.decisionId)),
    // 恢复边错误码：无匹配确认 vs 确认后配置变化；roles unresolved 时保留 INTAKE_ROLES_UNRESOLVED。
    ...(card.code ? {} : { code: accepted ? "INTAKE_FINGERPRINT_STALE" : "INTAKE_UNCONFIRMED" }),
    note: accepted ? "意图、角色模型或包模型在确认后发生变化：已重签意图确认卡，确认前不派发" : "意图确认尚未完成：确认意图与模型后再派发",
  }
}

// 旧任务迁移：无 roles → 优先取该角色最近一次实际派发模型，无历史才按 policy 解析（"迁移不换模型"）。
async function ensureRolesInitialized({ task, workflow, policy }) {
  const registry = await readRegistry(task)
  if(registry.corrupt)throw fail("AGENTS_STATE_CORRUPT","成员映射或角色事实不可核验："+registry.corrupt)
  const normalized = normalizeRoleEntries(registry.roles)
  if(normalized.invalid.length)throw fail("ROLES_CORRUPT","已登记的角色模型形状不合法；先核对具体事实。")
  const {missingRoles:missing}=inspectRoleReadiness(task,{roles:normalized.roles})
  if (!registry.corrupt && normalized.present && missing.length === 0 && normalized.invalid.length === 0) {
    return { roles: normalized.roles, source: "roles", registry, details: roleDetailsForCard(task, normalized.roles) }
  }
  const resolved = await resolveRoleModels({ task, workflow, policy })
  const roles = { ...normalized.roles }
  const initialized = []
  for (const detail of resolved.details) {
    if (roles[detail.role]) continue // 已固化的模型不是本次策略选出的，不重新登记其来源。
    const history = lastDispatchedModelRef(task, detail.role)
    const modelRef = history ?? detail.modelRef ?? null
    if (modelRef) roles[detail.role] = modelRef
    initialized.push({ ...detail, modelRef, effortState: modelRef ? (modelRef.effort ? "configured" : "omitted") : "unresolved", resolution: modelRef ? "resolved" : "unresolved", ...(history ? { migratedFrom: "journal-dispatched", tier: null, tierProvenance: null } : {}) })
  }
  const {missingRoles:unresolved}=inspectRoleReadiness(task,{roles})
  if(!initialized.some(r=>r.modelRef))return {roles,details:roleDetailsForCard(task,roles),source:"roles",unresolved,registry}
  const updated=await updateAgents(task,agents=>{agents.roles=roles},[{type:"roles-initialized",detail:{roles:initialized,partial:true,source:unresolved.length?"unresolved":"resolved-missing",profile:resolved.profile,entryId:resolved.entryId}}])
  return { roles, details: roleDetailsForCard(task, roles), source: "migrated", unresolved, warnings: resolved.warnings, registry: { ...registry, mappings: updated.agents.mappings, corrupt: null } }
}

// 旧 packages.json 只有 tier：首次 plan/推进时按当前快照物化（不换模型），失败不落半成品。
async function materializePackages({ task }) {
  const packages = Array.isArray(task.packages) ? task.packages : null
  if (!packages || packages.length === 0) return { packages }
  const needs = packages.filter((pkg) => !(pkg?.model && typeof pkg.model.provider === "string" && typeof pkg.model.modelName === "string"))
  if (needs.length === 0) return { packages }
  const registry = await readRegistry(task)
  const roles = normalizeRoleEntries(registry.roles).roles
  const resolved = await resolveTiers()
  const next = []
  const materialized = []
  for (const pkg of packages) {
    if (pkg?.model) {
      // 已有 model 的包不再保留旧 tier 字面量（tier 只作 tw plan 入参语法糖）。
      const { tier: _staleTier, ...rest } = pkg
      next.push(normalizePackageDefinition({ ...rest, model: normalizeModelRef(pkg.model, "packages." + pkg.id + ".model") }))
      continue
    }
    let modelRef = null
    if (pkg?.tier) {
      const hint = computeModelHint(resolved.tiers[pkg.tier], [])
      if (hint) {
        try { modelRef = modelRefFromHint(hint) } catch { modelRef = null }
      }
      if (!modelRef) {
        return { error: { code: "PLAN_MODEL_UNRESOLVED", message: "包 " + pkg.id + " 的旧 tier=" + pkg.tier + " 在当前调用快照无法解析（tier 未配置或候选池为空）", recovery: "补齐 team-work-dsh.tiers 后重试，或用 tw plan 重新登记包级模型（不改模型时可省略 model/tier，复用 roles.owner）" } }
      }
    } else {
      if (!roles.owner) return { error: { code: "PLAN_MODEL_UNRESOLVED", message: "包 " + pkg.id + " 未给 model/tier，且 agents.json.roles.owner 缺失", recovery: "先 tw roles --resolve 初始化角色模型，或 tw plan 为每包显式指定 model" } }
      modelRef = normalizeModelRef(roles.owner)
    }
    const { tier: _legacyTier, ...rest } = pkg
    next.push(normalizePackageDefinition({ ...rest, model: modelRef }))
    materialized.push({ id: pkg.id, modelRef, from: pkg.tier ? "tier" : "roles.owner" })
  }
  await appendEventsUnlocked(task, [{ type: "packages-model-materialized", detail: { packages: materialized, items: next } }])
  await atomicJson(path.join(task.root, "packages.json"), { items: next })
  task.packages = next
  return { packages: next, materialized }
}

// 派发取值（§3.8）：包级优先，否则角色级；缺失返回可恢复码，不现场解析配置、不猜。
function modelRefForDispatch(task, roles, role, pkg) {
  if (role === "owner" && pkg != null) {
    const def = (task.packages ?? []).find((entry) => entry.id === pkg)
    if (def?.model) return { modelRef: normalizeModelRef(def.model, "packages." + pkg + ".model"), source: "package" }
  }
  const ref = roles?.[role]
  if (ref) return { modelRef: normalizeModelRef(ref, "roles." + role), source: "roles" }
  return { error: role === "owner" && pkg != null ? "PACKAGE_MODEL_UNRESOLVED" : "ROLES_UNRESOLVED" }
}

// 旧未决升档卡收口（§3.3.3）：升档审批删除后，历史未决 escalation 卡必须幂等追加 decided:superseded，
// 否则任务会落在"已签发未失效"渲染分支永久静止。只增不改，审计保留。
function isLegacyEscalationCard(detail) {
  if (!detail) return false
  if (detail.escalationFingerprint !== undefined) return true
  return (detail.choices ?? []).some((choice) => choice?.grant === "approve-escalation" || /降回默认档/.test(String(choice?.label ?? "")))
}

async function settleLegacyEscalations(task) {
  const settled = new Set(task.journal.filter((event) => event.type === "decided").map((event) => event.detail.decisionId))
  const stale = task.journal.filter((event) => event.type === "decision-issued" && event.detail && !settled.has(event.detail.decisionId) && isLegacyEscalationCard(event.detail))
  if (!stale.length) return 0
  await appendEventsUnlocked(task, stale.map((event) => ({ type: "decided", detail: { decisionId: event.detail.decisionId, disposition:"superseded", reason: "升档审批机制已删除" } })))
  return stale.length
}

// 换模型卡的当前指纹（E2）：按当前 roles/packages 与当前会话首派模型重算，供 decide/run/推进校验
// "展示的卡仍是当前配置对应的那张卡"；配置变了旧卡必须 superseded 重签，不能答成 keep-session。
async function currentFreshFingerprint(task, detail) {
  if (!detail || typeof detail !== "object") return { error: "REQUIRES_FRESH_SESSION" }
  const registry = await readRegistry(task)
  const roles = normalizeRoleEntries(registry.roles).roles
  const model = modelRefForDispatch(task, roles, detail.role, detail.package ?? null)
  if (model.error) return { error: model.error }
  const from = sessionFirstModelRef(task, registry.mappings, detail.role, detail.package ?? null, detail.sessionId)
    ?? (detail.fromModelRef ? canonicalModelRef(detail.fromModelRef) : null)
  if (!from) return { error: "REQUIRES_FRESH_SESSION" }
  return {
    fingerprint: digestValue({ role: detail.role, sessionId: detail.sessionId, from, to: model.modelRef }),
    fromModelRef: from,
    toModelRef: model.modelRef,
  }
}

// 已有会话换模型门（§3.6）：续派会话首派模型与当前配置不一致 → 签发三选项卡；选"保留"后按 keptModelRef
// 固化（rolesDigest 变化才再问）。会话不可热替换模型，本门只决定"保留旧会话 / 重开 / 回滚"。
async function freshSessionGate({ task, state, cards }) {
  const registry = await readRegistry(task)
  const excludedKeys = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
  const released = releasedKeys(task.journal, registry)
  const roles = normalizeRoleEntries(registry.roles).roles
  // 绑定指纹只覆盖模型配置（roles + packages）；intent 文本变化不应让"保留旧会话"重新问一次。
  const snapshot = intakeSnapshot({ task, roles, packages: task.packages })
  const rolesDigest = digestValue({ roles: snapshot.roles, packages: snapshot.packages })
  for (const card of cards) {
    if (!card.continuation) continue
    const target = resolveContinuationTarget({ journal: task.journal, agentMaps: registry.mappings, excludedKeys, releasedSessionIds: released.sessionIds }, { key: card.key, role: card.role, package: card.package ?? null })
    const prevKey = target.kind === "found" ? target.prevKey : null
    const sessionId = prevKey ? registry.mappings[prevKey] : null
    if (!sessionId) continue
    // 基线 = 当前会话（sessionId）在当前阶段/最近 reset 之后的首派模型；旧数据无起始映射才回退全任务首派。
    const from = sessionFirstModelRef(task, registry.mappings, card.role, card.package ?? null, sessionId)
      ?? lastDispatchModelRefFor(task, card.role, card.package ?? null)
      ?? firstDispatchModelRef(task, card.role, card.package ?? null)
    if (!from || !card.modelRef || modelRefsEqual(from, card.modelRef)) continue
    const keep = (task.decisions ?? []).filter((decision) => decision.grant === "keep-session" && decision.sessionId === sessionId && decision.role === card.role).at(-1)
    if (keep?.keptModelRef && keep.rolesDigest === rolesDigest) {
      card.modelRef = normalizeModelRef(keep.keptModelRef, "keep-session.keptModelRef")
      continue
    }
    const decisionId = "fresh-" + randomBytes(3).toString("hex")
    // 包波的模型来自 packages[].model（包级优先）；无包波来自 roles[role]。回滚对象随来源而定。
    const rollbackTarget = card.package != null ? "package" : "roles"
    const rollbackLabel = rollbackTarget === "package" ? "回滚包模型到旧值" : "回滚 roles 到旧值"
    const rollbackDesc = (rollbackTarget === "package" ? "将包 " + card.package + " 的模型恢复为首派模型" : "将角色模型恢复为首派模型") + "；只确认本项回滚"
    const reason = "模型变更确认（已有会话不可热替换模型）：续派会话 " + sessionId + "（" + card.role + (card.package ? " · 包 " + card.package : "") + "）首派模型 " + describeModelRef(from) + "，当前配置 " + describeModelRef(card.modelRef) + "。请选择：保留原会话按旧模型继续 / 作废当前波并重开会话（全新上下文）/ " + rollbackLabel + "。"
    const choices = [
      { n: 1, label: "保留原会话", desc: "按首派模型继续，之后不再重复出卡", grant: "keep-session" },
      { n: 2, label: "作废当前波并重开会话", desc: "写 session-reset，用新模型全新上下文（原会话上下文不延续）", grant: "retire-and-recreate" },
      { n: 3, label: rollbackLabel, desc: rollbackDesc, grant: "rollback-model" },
    ]
    const requiresFreshSession = { role: card.role, package: card.package ?? null, sessionId, fromModelRef: from, toModelRef: card.modelRef, target: rollbackTarget, waveId: card.waveId ?? null, scene: state.stage, rolesDigest }
    await appendEventsUnlocked(task, [{ type: "decision-issued", detail: { decisionId, gateId: null, reason, choices, requiresFreshSession, freshSessionFingerprint: digestValue({ role: card.role, sessionId, from, to: card.modelRef }) } }])
    return { card: { ok: true, task: task.name, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision", code: "REQUIRES_FRESH_SESSION", decisionId, question: reason, choices, requiresFreshSession, note: "已有会话换模型需显式确认：按卡片选项作答后再推进" } }
  }
  return {}
}

// 包模型不可解析 / 角色未解析的统一 blocked 卡（不写 dispatched 事实）。
function modelResolutionCard({ task, state, error }) {
  const code = error.code ?? "ROLES_UNRESOLVED"
  return {
    ok: true,
    task: task.name,
    stage: state.stage,
    status: "blocked",
    code, ...(error.missingRoles?{missingRoles:error.missingRoles}:{}),
    next: "configure-model",
    blockers: [{ code, message: error.message, recovery: error.recovery }],
    note: "未写入派发事实；修复角色/包级模型后可原样重试。",
  }
}

// 当前阶段双指纹（B 同源化：runStatusCard / runTransition / cmdDecide 三处共用同一计算——
// 渲染失效检测、签发锚点与 decide 校验不漂移）
function currentArtifactFpOf(task, state) {
  return artifactFingerprints(
    task.artifacts.items.filter((i) => i.stage === state.stage),
    Array.isArray(task.packages) && task.packages.length ? task.packages : null,
  )
}
function currentReviewFpOf(task, state, workflow, policy) {
  const stageDef = workflow.stages.find((st) => st.id === state.stage)
  const sp = scenePolicy(policy, stageDef?.teamScene ?? "implementation", { intent: authorizedEffectiveIntent(task), stageId: state.stage, stageDef })
  const { executionFloor } = executionContractOf(task)
  return { reviewFp: reviewChainFingerprint({ reports: task.reports.filter((r) => r.stage === state.stage), journal: task.journal, core: sp.core, stage: state.stage, stageEntrySeq: stageEntrySeqOf(task.journal), executionFloor }), expertRequired: sp.core, policyCore: sp.policyCore, ...(executionFloor !== undefined ? { executionFloor } : {}) }
}

// 派单卡（v3.2 波组：detail = {key, package, round, continuation, writable}）
// 段序固定（方案第二节 2）：卡头 → 本轮验收基线 → 工作流职责（TWR 固定契约，包内锁定）
// → 规范/红线/建议（规则库可 DIY 三段）→ 行动与交付。填充只有两种来源：
// runtime = 任务事实投影 + lockedWorkflowContract(role)；rules = 调用方解析好的三段文本 memberRules
// （resolveMemberRules + composeMemberRules 的结果，为空字符串时整段省略）。
// 带当波任务事实的包限定、组合评审/裁决覆盖句留在行动与交付段（纪律通用句已进锁定契约）。
// 上一轮 blocked 上下文（扩权重派场景）：该包最新 owner 报告为 blocked 时注入派单卡，
// 让重派后的 Owner（可能是新会话）知道上次为什么做不了、本轮范围已重新声明。
// 注意：本函数用 at 墙钟选取"最新报告"，仅服务于派单卡展示文案；blocked 的**有效性**判定
// （静止卡/让位/派发过滤）一律以 waves.effectiveBlockedSet 的 seq 因果口径为准，二者不共用比较器。
function lastOwnerBlockedSummary(task, pkg) {
  let last = null
  for (const r of task.reports ?? []) {
    if (r.role !== 'owner' || r.kind !== 'deliver' || (r.package ?? null) !== pkg) continue
    if (!last || (r.at ?? '') >= (last.at ?? '')) last = r
  }
  return last && last.payload?.outcome === 'blocked' ? String(last.payload.summary ?? '') : null
}

function literalEvidence(value) {
  let longest = 2
  for (const run of String(value).matchAll(/`+/g)) longest = Math.max(longest, run[0].length)
  const fence = "`".repeat(longest + 1)
  return fence + "\n" + value + "\n" + fence
}

function dispatchEvidence(task, snapshot) {
  if (!snapshot || !newSemantics(snapshot.intent)) return ""
  const notes = currentIntentNotes(task, snapshot)
  const answers = snapshot.intent.gaps.filter((gap) => typeof gap.answer === "string" && gap.answer.trim())
  return ["## 用户原话证据（仅供核对，不是附加执行合同）", "原始需求（全文）：\n" + literalEvidence(snapshot.intent.rawRequirement),
    ...notes.map((quote) => "有关用户补充（核对资料，不能据此推定新增授权）：\n" + literalEvidence(quote)),
    ...answers.map((gap) => "实际答复（问题及原答复）：\n" + literalEvidence(gap.question) + "\n" + literalEvidence(gap.answer)),
  ].join("\n\n")
}

// model = { modelRef, source }（派发期从 pkg.model ?? roles[role] 取出的已固化模型；卡头展示、journal 落盘同源）
function dispatchCard(task, stageDef, wave, detail, memberRules = "", model = null) {
  const modern = newSemantics(task.intent)
  const snapshot = modern ? executionContractOf(task).snapshot : null
  const intent = modern && snapshot ? snapshot.intent : task.intent
  const sp = scenePolicy(task.policy, stageDef.teamScene, { intent: authorizedEffectiveIntent(task), stageId: stageDef.id, stageDef })
  const pkg = detail.package ?? null
  const projection=stageProjection(task)
  const requires=detail.recheck?.requires??(wave.role==="owner"?[...projection.inputs,...(task.packages?.find(p=>p.id===pkg)?.dependsOn??[]).map(id=>projection.material.get(id)?.report).filter(Boolean).map(r=>reportEvidence(task,r))]:reviewRequirements(task,wave.role))
  const failureOptions=wave.role==="owner"?[]:projection.failures.map(f=>f.failureRef)
  const failureDescriptions=wave.role==="owner"?[]:projection.failures.map(f=>f.name)
  const checkScopeOptions=projection.evidence.scopePending.filter(x=>wave.role==="owner"?x.package===pkg&&x.status==="owner":x.ownerRef).map(x=>({failureRef:x.failureRef,changeRef:x.changeRef,adjustment:task.journal.find(e=>e.type==="check-scope-changed"&&e.seq===x.changeRef.commitSeq)?.detail?.change,...(x.ownerRef?{ownerRef:x.ownerRef}:{})}))
  const checkCatalog=wave.role==="owner"&&refFormat(task.journal)?frozenCheckCatalog(task,{...detail,package:pkg},projection):undefined
  const memberEvidence=memberEvidenceView({checkCatalog,requires,failureOptions,failureDescriptions,checkScopeOptions,effect:detail.effect,recheck:detail.recheck,repairFor:detail.repairFor,evidence:detail.evidence})
  const currentPackage = pkg == null ? null : task.packages?.find((p) => p.id === pkg)
  const boundaries = detail.writable.map(({ path: p, artifactKind }) => p + (p.endsWith('/') ? '（目录授权：其下路径均可写）' : '') + (pkg ? '（包 ' + pkg + '，产出物 ' + artifactKind + '）' : '（产出物 ' + artifactKind + '）'))
  const lastBlocked = (wave.kind === 'produce' || wave.kind === 'respond') ? lastOwnerBlockedSummary(task, pkg) : null
  const intro = detail.continuation ? '# 续派（key: ' + detail.key + '）——你在原上下文基础上继续' : '# 派单（key: ' + detail.key + '）'
  const headLine = '任务：' + task.name + '；阶段：' + stageDef.id + '（' + stageDef.label + '）；角色：' + wave.role + '；轮次：' + (detail.round ?? wave.round) + (pkg ? '；包：' + pkg : '') + (detail.waveId ? '；波：' + detail.waveId : '') +
    (model?.modelRef ? '；模型：' + model.modelRef.provider + '/' + model.modelRef.modelName + '（推理强度 ' + (model.modelRef.effort ?? '省略') + '）· 来源 ' + (model.source ?? 'roles') : '')
  // 当前验收基线由同一事实投影，两种正文及在途重建都携带一次。
  const contextParts = [
    '## 本轮验收基线',
    '任务总目标（背景；你的职责以本派单角色、范围和完成标准为准）：' + intent.objective,
    intent.constraints.length ? (modern ? '必要条件（本次必须满足）：\n' : '约束：\n') + intent.constraints.map(c=>'- '+clauseDisplay(c)).join('\n') : '',
    modern ? '本次明确不要求：\n' + (intent.waivers.map(v=>'- '+clauseDisplay(v)).join('\n') || '（无额外豁免）') : '',
    intent.exclusions.length ? (modern ? '明确禁止：\n' : '排除：\n') + intent.exclusions.map(c=>'- '+clauseDisplay(c)).join('\n') : '',
    modern ? '当前阶段预期产出：' + ((stageDef.outputs ?? []).join('、') || '无') : '',
    intent.scope && typeof intent.scope === 'object' && Object.keys(intent.scope).length
      ? '范围（intent.scope）：\n' + Object.entries(intent.scope).map(([key, value]) => '- ' + key + '：' + (Array.isArray(value) ? (key==='notes'?value.map(clauseDisplay):value).join('、') : String(value))).join('\n')
      : '',
    Array.isArray(intent.acceptance) && intent.acceptance.length ? (modern ? '本次必须满足（验收）：\n' : '验收（intent.acceptance）：\n') + intent.acceptance.map(a=>'- '+clauseDisplay(a)).join('\n') : '',
    wave.role === 'owner' && Array.isArray(currentPackage?.done) && currentPackage.done.length ? '本包完成标准：\n' + currentPackage.done.map(d=>'- '+clauseDisplay(d)).join('\n') : '',
    (wave.role === 'challenger' || wave.role === 'expert') && task.packages?.some((p) => Array.isArray(p.done) && p.done.length)
      ? '各包完成标准（仅验收已交付包）：\n' + task.packages.filter((p) => Array.isArray(p.done) && p.done.length).map((p) => p.id + '：\n' + p.done.map(d=>'- '+clauseDisplay(d)).join('\n')).join('\n')
      : '',
  ]
  // 包限定与组合职责带着本波任务事实（哪个包、本轮已交付哪些包），属 runtime 尾段而非固定契约。
  const scopeParts = [
    wave.role === 'owner' && pkg ? '你仅承担本包 ' + pkg + '；总目标中的其他包与团队组织要求由 Lead 处理。' : '',
    wave.scope === 'consolidation' || (wave.kind === 'verdict' && task.packages?.length) ? '组合评审/裁决仍覆盖本轮已交付包的组合制品。' : '',
  ]
  // §6.1：Owner 首派/续派正文列出该包上一条未作废有效报告的完整路径清单（不存在则明确为空）。
  const baseline = (wave.role === 'owner')
    ? (() => {
        const stageReports = (task.reports ?? []).filter((r) => r.stage === stageDef.id)
        const base = deliverBaselines({ journal: task.journal ?? [], reports: stageReports }).get(pkg)
        if (!base) return null
        const paths = Array.isArray(base.report.files) && base.report.files.length > 0
          ? base.report.files.map((f) => f.path)
          : (Array.isArray(base.report.payload?.paths) ? base.report.payload.paths.map(String) : [])
        return { reportId: base.report.reportId, ver: base.report.ver ?? 1, paths }
      })()
    : null
  const hints = renderMemberActionHint({ task: task.name, key: detail.key, role: wave.role, hasWritable: detail.writable.length > 0, baseline,recheck:detail.effect==="recordRecheck", commandPrefix: twCommand() })
  const keep=wave.role==="owner"&&detail.effect!=="recordRecheck"?materialScope(task,{...detail,stage:stageDef.id}).keepCandidates:[]
  const tailParts = [
    '## 行动与交付',
    scopeParts[0],
    scopeParts[1],
    wave.role === 'owner' ? '可写路径（仅限）：\n' + (boundaries.map((b) => '- ' + b).join('\n') || '（无，纯回应派单）') : '只读派单：不得修改任何文件',
    keep.length?"只读原样保留（交付时仍逐项列出，未经实际移出授权不得漏列、删改）：\n"+keep.map(f=>"- "+f.path+":"+f.kind+" · "+f.digest).join("\n"):"",
    detail.effect==='recordRecheck'?'本次只复验，不发布材料；不得写产品文件，paths 留空。':hints.baselineNotice,
    detail.retakeFor?'本轮按已批准原范围或定向证据重新取证，按实际报告效果提交。':'',
    Object.keys(memberEvidence).length?'本轮材料、修复、复验及义务证据（failure 与不适用证据沿本单项号，Owner 同项列 not-run）：'+JSON.stringify(memberEvidence):'',
    // §4 写边界补强（phase3 方案）：声明越界后果——三层防线可见化（派单纪律/ deliver 校验/快照恢复）
    wave.role === 'owner' ? '可写范围外的修改会被 deliver 拒绝；已越界污染的产出物可在恢复轮回滚（Lead 预览可信快照，经确认与授权后恢复）。不要尝试绕过。' : '',
    wave.scope === 'consolidation' ? '组合评审：对象是本轮全部已交付包的组合制品——重点审包间接缝、需求偏移与集成风险；findings 请标注 package 归属（哪个包的问题）。被审制品清单：' + NLART(task, stageDef.id) : '',
    reviewVerdictContext(task, stageDef.id, wave),
    // D6（台账）：评审/裁决派单内嵌包计划事实——把编排事实给到裁决者，
    // 消除"缺包误判 rework"（topo-e2e w17 实例：expert 不知道未交付包会自动解锁派发）
    (wave.role === 'challenger' || wave.role === 'expert') && Array.isArray(task.packages) && task.packages.length
      ? (() => {
          const excluded = supersededKeys(task.journal ?? [])
          return '本任务包计划：' + task.packages.map((p) => {
            const delivered = (task.reports ?? []).some((r) => r.stage === stageDef.id && r.kind === 'deliver' && r.payload?.outcome !== 'blocked' && (!r.dispatchKey || !excluded.has(r.dispatchKey)) && r.package === p.id)
            return p.id + (delivered ? '（已交付）' : '（未交付' + ((p.dependsOn ?? []).length ? '，依赖满足后自动派发' : '') + '）')
          }).join('、') + '——未交付包不构成 rework 依据；仅用于了解计划，对完整性的非阻塞顾虑写进 summary 或已有交付物。' + (modern ? '\n各包范围及依赖（计划事实）：\n' + task.packages.map((p) => '- ' + p.id + '；可写：' + p.writable.join('、') + '；依赖：' + ((p.dependsOn ?? []).join('、') || '无')).join('\n') : '')
        })()
      : '',
    detail.effect==='recordRecheck'?'完成后用 deliver 交真实检查（--pass-check/--fail-check/--not-run-check）；不传路径（不换版）。':'完成后调用：' + hints.actionHint,
    wave.kind === 'verdict' ? 'Expert 分别判断技术结论与本版交付形态，提供真实依据、信心和建议；用 review 提交，不只写文字。' : '',
    wave.kind === 'respond' ? reworkContext(task, stageDef.id, pkg) : '',
    lastBlocked ? '## 上一轮 blocked 原因\n' + lastBlocked + '\n本轮路径仅是可写边界，不代表争议已获用户批准；先核明确方向与授权，再按原合同工作。若仍不能完成，以 --outcome blocked 报告并保留原有效制品，不自行扩权。' : '',
    '上下文与派单已内嵌；不要读取 .team-work 内部状态，不要扫描项目外路径。',
  ]
  // 保留全量变体与恢复选择；续派也带当前基线，不依赖成员记忆旧条件。
  const join = (sections) => sections.filter(Boolean).join('\n\n')
  const disciplineParts = [lockedWorkflowContract(wave.role, { modern }), memberRules]
  const evidence = dispatchEvidence(task, snapshot)
  const prompt = join([intro, headLine, ...contextParts, ...disciplineParts, ...tailParts, wave.role !== "owner" || !detail.continuation ? evidence : ""])
  const promptFull = detail.continuation
    ? join([
        '# 续派全量变体（key: ' + detail.key + '）——原会话上下文不可用时的自足派单',
        headLine,
        ...contextParts,
        ...disciplineParts,
        ...tailParts,
        evidence,
      ])
    : prompt
  return {
    ok: true,
    task: task.name,
    stage: stageDef.id,
    status: 'working',
    next: 'dispatch',
    transition: 'dispatch',
    dispatch: {
      key: detail.key, briefVersion:1,
      ...(detail.waveId ? { waveId: detail.waveId } : {}),
      role: wave.role,
      // tier 仅展示/权重用：角色档位（owner 含 risk 升档），不再读包 tier；实际模型以 modelRef 为准。
      tier: roleTierFor(task, sp, wave.role),
      ...(model?.modelRef ? { modelRef: model.modelRef, modelSource: model.source ?? 'roles' } : {}),
      round: detail.round ?? wave.round,
      kind: wave.kind,
      ...(pkg != null ? { package: pkg } : {}),
      continuation: Boolean(detail.continuation),
      ...(wave.causeDecisionId ? { causeDecisionId: wave.causeDecisionId } : {}),
      writable: detail.writable ?? [],...(detail.ownerSelectionRef?{ownerSelectionRef:detail.ownerSelectionRef}:{}),requires:[...requires,...checkScopeOptions.filter(x=>wave.role==="owner"&&!requires.some(r=>sameValue(r,x.changeRef))).map(x=>x.changeRef)],failureOptions,checkScopeOptions,...(checkCatalog?{checkCatalog}:{}),...(detail.effect?{effect:detail.effect}:{}),...(detail.recheck?{recheck:detail.recheck}:{}),...(detail.repairFor?{repairFor:detail.repairFor}:{}),...(detail.retakeFor?{retakeFor:detail.retakeFor}:{}),...(detail.evidence?{evidence:detail.evidence}:{}),
      ...(wave.scope ? { scope: wave.scope } : {}),
      prompt,
      ...(detail.continuation ? { promptFull } : {}),
    },
  }
}

// 开任务（§3.1/§3.4）：initTask 写 intent → 锁内解析三角色 ModelRef 写 agents.json.roles
// → journal roles-initialized；首次推进才签发完整意图确认卡。
// 仅核已经可以观察的物理写界；尚未创建的合法路径保留给后续阶段。
async function validateSuccessorPaths(projectRoot,rows){for(const row of rows??[]){const declarations=(row.packages??[{id:null,writable:row.writable}]).flatMap(p=>p.writable.filter(w=>w!=='none').map(w=>({owner:p.id,path:parseWritableEntry(w).path})));await assertDistinctResources(projectRoot,declarations)}}

async function cmdOpen({ projectRoot, direction, name, objective, entry, risk, expertReview, expertStages, rawRequirement, access, routeRequests, replace = {}, gaps = [] }) {
  validateReplace(replace)
  let openClauses
  if(INTAKE_VERSION===REF_VERSION){openClauses=prepareClauses({input:requestedLists({replace,access}),seq:1});({replace,access}=applyClauseValues({replace,access},openClauses.values));routeRequests=bindRouteClauses(routeRequests??[],{acceptance:replace.acceptance??[],constraints:replace.constraints??[]},openClauses.declared)}
  const { constraints = [], exclusions = [], scopeNotes = [], acceptance = [] } = replace
  if (!name || !objective) throw fail("OPEN_INPUT_REQUIRED", "open 需要 --name 与 --objective")
  if (risk && !COMMAND_SPECS.open.flags.risk.enum.includes(risk)) throw fail("USAGE", "--risk 只能是 normal | high | critical（只升 owner 角色档；包级模型由 tw plan 显式指定）", { issues: [{ flag: "--risk", rule: "risk" }] })
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const resolvedEntry = entry ?? "research"
  const entryStage = workflow.stages.find((s) => s.id === resolvedEntry)
  if (!entryStage) throw fail("ENTRY_UNKNOWN", `未知阶段：${resolvedEntry}`)
  const completion = entry ? { mode: "through-stage", stage: entry } : { mode: "workflow" }
  const expert = reviseExpertReview(null, { expertReview, expertStages }, workflow)
  const normalizedGaps = normalizeNewGaps(gaps, [], "--gap")
  const scope = {
    entry: resolvedEntry,
    outputs: (entryStage.outputs ?? []).map(String),
    notes: scopeNotes,
  }
  const accessRequest=validateAccessRequest({workflow,scope:{entry:resolvedEntry,completion},journal:[],name},{intent:{access,routeRequests:routeRequests??[]},packages:[]})
  await validateSuccessorPaths(projectRoot,accessRequest.successors)
  await initTask({
    projectRoot, name, objective, entry: resolvedEntry, completion, workflowDigest: workflow.version,
    stages: workflow.stages.map((s) => s.id), risk, intakeVersion: INTAKE_VERSION,
    intent: {
      rawRequirement: typeof rawRequirement === "string" ? rawRequirement : "",
      constraints,
      exclusions,
      scope,
      acceptance,
      waivers: replace.waivers ?? [],
      gaps: normalizedGaps,
      access:accessRequest, routeRequests:validateRouteRequests(routeRequests??[],workflow,{completion}),
      ...(expert ? { expertReview: expert } : {}),
    },
  })
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  return withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const resolved = await resolveRoleModels({ task, workflow, policy })
    const unresolved = requiredRolesForTask(task, { useProposed: true }).filter((role) => !resolved.roles[role])
    const snapshot = intakeSnapshot({ task, roles: resolved.roles, packages: task.packages })
    const preparation = intentPreparation(task, null, snapshot, expandDirectionClauses(direction,snapshot,openClauses), () => true)
    await updateAgents(task,agents=>{agents.roles=resolved.roles},[{ type: "roles-initialized", detail: { roles: resolved.details, source: resolved.source, profile: resolved.profile, entryId: resolved.entryId, ...(unresolved.length ? { unresolved } : {}) } }, ...[preparation].filter(Boolean)])
    const baseNote = entry ? `任务从 ${entry} 介入，将运行到该阶段验收` : "任务将运行完整工作流"
    const riskNote = risk && risk !== 'normal' ? `；按 ${risk} 档运行：owner 角色档解析为 ${risk === 'critical' ? 'expert' : 'senior'}` : ""
    const unresolvedNote = unresolved.length ? '；角色模型 unresolved（' + unresolved.join('、') + '）：补齐配置后 tw roles --resolve 重建' : ''
    return {
      ok: true, task: name, stage: resolvedEntry, status: "preparing", next: "dispatch",
      roles: resolved.roles,
      ...(unresolved.length ? { unresolved } : {}),
      note: baseNote + riskNote + '；角色与分工准备完成后，首次推进核对用户方向，只有存在待对齐内容才签意图卡' + unresolvedNote,
    }
  })
}

// 归档后的任务不是"不存在"：返回只读摘要卡（E2E-14 精神 + §5.2 归档只读摘要）
async function archivedCard(projectRoot, name) {
  try {
    const manifest = JSON.parse(await readFile(path.join(archiveRoot(projectRoot, name), "manifest.json"), "utf8"))
    return { ok: true, task: name, status: "archived", next: "none", form: manifest.form, archivedTo: ".team-work/archive/" + name, objective: manifest.objective, note: "任务已归档（只读）；后续工作请新开任务引用归档名" }
  } catch (error) {
    if (error.code !== "ENOENT") throw error
    return null
  }
}

// 查询只读取实际事实，不输出推进器、可投递正文或默认写动作。
async function cmdRun({projectRoot,name}){
  const {workflow,policy}=await loadDefinitions(projectRoot)
  if(!await taskExists(projectRoot,name)){
    const archived=await archivedCard(projectRoot,name)
    if(archived){delete archived.next;archived.note="任务已归档；原写者和权限不可用于新任务。";return archived}
  }
  const task=await loadTask(projectRoot,name,{workflow,policy}),stage=currentStageOf(task.journal,task.scope)
  const verification=await verifyStageArtifacts(projectRoot,task,stage),state=deriveTask({...task,artifactVerification:verification})
  return readStatusFacts(projectRoot,task,state,verification)
}

// 只读状态卡渲染（cmdRun 专用）：分支与 runTransition 平行但零写入——runTransition 是 dispatch 通道的
// 推进器（唯一写者），本函数只呈现事实与指路。天然只读的行为保留：归档摘要卡、completed 幂等完成卡、
// wait-inflight 在途重建卡；决定卡仅呈现已签发的（首签归 dispatch，§7.5.3），签发指纹失效时给重签指引
// 而不作废旧卡（作废/重签都是写，归 dispatch 通道——封堵「run 反复重签」的死循环写路径，§7.5.2）。
function authorizationCard(task,state){
  const authorization=state.next.authorization,needsUser=authorization.status==='needs-confirmation'
  return {ok:true,task:task.name,stage:state.stage,status:needsUser?'awaiting-user':'blocked',next:needsUser?'authorize':'recover',transition:needsUser?'await-authorization':'blocked',code:authorization.code,message:authorization.reason,actionPlan:state.next,missingKeys:authorization.missingKeys,suggestedItems:authorization.suggestedItems,
    ...(state.gate?{passed:state.gate.passed,preHumanReady:state.gate.preHumanReady,seal:state.gate.seal}:{}),
    fix:needsUser?'完整呈现本次缺项，请 Human 明确授权；用 tw intent --task '+task.name+' --access 按实际 suggestedItems 补权或调整已耗尽项、取消对应排除规则，并保留其他已授权规则；确认后再推进。尚无授权时不派发、不走边。':authorization.reason}
}
// 编排绑定内部的只读重验 seam，仅在真实派发中取冻结完整正文，不开放为 CLI 命令。
export async function inspectDispatchInflight({projectRoot,name,allowTerminal=false}){
  const {workflow,policy}=await loadDefinitions(projectRoot),initial=await loadTask(projectRoot,name,{workflow,policy})
  return withTaskWrite(initial, async()=>{
    const task=await loadTask(projectRoot,name,{workflow,policy})
    if(invocation()?.surface!=="dispatch"||!invocation()?.caller||boundActor(task)?.role!=="Lead"&&!(allowTerminal&&!task.journal[0]?.detail.creation?.leadSession))throw fail("AUTH_ACTOR_INVALID","原 Lead 绑定不可核验。")
    const state=deriveTask(task)
    return {ok:true,stage:state.stage,transition:state.next.kind==="wait-inflight"?"wait-inflight":"none",inflight:state.next.kind==="wait-inflight"?await inflightDispatches(projectRoot,task,state.stage):[]}
  })
}
// 同一实际 W 与旧写者守卫，供只读现况及实际派发点使用；查询不创建 key、读取规则或写入。
function ownerDeclarations(task,wave){
  return (wave.owners??[{package:null,round:wave.round,continuation:wave.continuation}]).map(owner=>({owner,selection:ownerScopeForDispatch(task,owner)}))
}
function ownerWriterSafety(task,registry,declarations){return writerSafetyOf(task,registry,declarations.flatMap(d=>d.selection.writeNow??[]))}
const safetyCondition='重叠旧写者已核实停写或撤权，且实际会话登记可核验。'
async function readStatusFacts(projectRoot,task,state,verification){
  const {stage}=state,entry=stageEntrySeqOf(task.journal),info=await intakeState(task),accepted=currentConfirmedIntake(task)
  const intake={issued:task.journal.some(e=>e.type==="decision-issued"&&e.detail.gateId===INTAKE_GATE),confirmed:accepted?.fingerprint===info.fingerprint,fingerprint:info.fingerprint}
  const completed=task.journal.find(e=>e.type==="task-completed"),blockers=[]
  const paused=await restorePause(task);if(paused)blockers.push(paused)
  let safety=null,registryBlocked=Boolean(paused)
  if(!completed){
    if(state.next.reason)blockers.push({requirement:'当前实际动作的阻碍',evidence:[],recovery:'明确相关必要条件及实际授权；保持原事实。',message:state.next.reason})
    const registry=await readRegistry(task)
    registryBlocked=registryBlocked||Boolean(registry.corrupt)
    if(registry.corrupt)blockers.push({code:'AGENTS_STATE_CORRUPT',requirement:'会话登记可核验',evidence:[registry.corrupt],recovery:'可信原会话映射及登记事实可核验。'})
    if(state.next.kind==='dispatch'&&state.next.wave?.role==='owner'&&intake.confirmed){
      const declarations=ownerDeclarations(task,state.next.wave)
      if(declarations.every(d=>!d.selection.problem)){
        const actual=ownerWriterSafety(task,registry,declarations)
        if(actual.required){safety={status:actual.status,required:true,conflicts:actual.conflicts};blockers.push({code:'WRITER_SAFETY_UNKNOWN',requirement:'旧写者停写尚未核实',evidence:actual.conflicts,recovery:safetyCondition})}
      }
    }
    if(state.gate)blockers.push(...state.gate.blockers.map(readBlocker))
    else if(executionContractOf(task).contractReady){
      const p=stageProjection({...task,artifactVerification:verification})
      for(const failure of p.failures)blockers.push({requirement:'检查未通过：'+failure.name,evidence:[failure.failureRef],recovery:'实际失败获得合法修复与原观察包复验，并有独立复评。'})
      for(const [pkg,r] of p.retakes)blockers.push({requirement:'尚未兑现定向取证：'+(pkg??'单 Owner'),evidence:[{requestId:r.requestId,baseline:r.baseline,effect:r.effect}],recovery:'绑定该请求的真实新派单与有效材料或复验报告，所需权限、依赖和轮额齐备。'})
    }
    if(!intake.confirmed)blockers.push({requirement:"当前完整意图及范围尚未核准"})
    const missingRoles=requiredRolesForTask(task,{useProposed:!intake.confirmed}).filter(role=>!info.roles[role])
    if(missingRoles.length)blockers.push({code:"INTAKE_ROLES_UNRESOLVED",missingRoles,requirement:"实际所需角色模型齐备"})
    if(!task.packages?.length&&!stageWritable(task.scope,task.scope.entry,stage))blockers.push({code:"DISPATCH_INPUT_REQUIRED",requirement:"本阶段尚无明确计划范围",outputs:task.workflow.stages.find(s=>s.id===stage)?.outputs??[]})
    if(!verification.ok)blockers.push(...verification.mismatches.map(m=>({...m,requirement:"可信同版字节或已获准的新材料基线"})))
  }
  const open=pendingDecisionsOf(task).open
  const cards=open.length?await pendingCardLists(projectRoot,task,stage,open.map(cardOf)):{}
  const single=open.length===1?(cards.pendingDecisions?.[0]??cards.staleDecisions?.[0]):null
  const inflight=state.next.kind==="wait-inflight"?await inflightDispatches(projectRoot,task,stage,{includePrompt:false}):[]
  if(inflight.some(w=>w.writerSafety?.required))blockers.push({code:'WRITER_SAFETY_UNKNOWN',requirement:'在途实际写者放行仍需旧会话停写证据',evidence:inflight.filter(w=>w.writerSafety?.required).map(w=>w.key),recovery:safetyCondition})
  const wave=state.wave?{kind:state.wave.kind,role:state.wave.role,round:state.wave.round,state:inflight.length?"inflight":state.next.kind==="dispatch"?"pending":state.wave.kind==="done"?"done":"reported"}:null
  const authorization=state.next.authorization
  return {ok:true,task:task.name,stage,status:completed?"completed":registryBlocked||(safety||!verification.ok)&&state.next.kind!=="wait-inflight"&&!open.length?"blocked":!intake.confirmed&&!open.length?"preparing":state.status,journalSeq:task.journal.at(-1)?.seq??0,
    ...(completed?{form:completed.detail.form??(completed.detail.partial?"partial":"completed")}:{}),wave,intake,
    materials:[...deliverBaselines({journal:task.journal,reports:task.reports.filter(r=>r.stage===stage)}).values()].map(b=>({package:b.package,reportId:b.report.reportId,ver:b.report.ver,files:b.report.files?.map(f=>({path:f.path,kind:f.kind,digest:f.digest}))})),
    reports:task.reports.filter(r=>r.stageEntrySeq===entry).map(r=>({reportId:r.reportId,ver:r.ver,role:r.role,package:r.package,round:r.round,outcome:r.payload.outcome??r.payload.recommendation})),
    ...(inflight.length?{inflight:inflight.map(d=>({key:d.key,dispatchKey:d.key,waveId:d.waveId,role:d.role,package:d.package,round:d.round,registered:d.registered,mappedAgentId:d.mappedAgentId,expectedAgentId:d.expectedAgentId,registeredUnresolved:d.registeredUnresolved,promptFrozen:d.promptFrozen,writerSafety:d.writerSafety?.required?{required:true,conflicts:d.writerSafety.conflicts}:undefined}))}:{}),
    ...(refFormat(task.journal)&&!open.length?{constraints:task.intent.constraints,acceptance:task.intent.acceptance,waivers:task.intent.waivers,exclusions:task.intent.exclusions,scope:task.intent.scope,packages:task.packages??[],failures:stageProjection(task).failures}:{}),blockedPackages:completed?[]:blockedEvidenceOf(task,stage),...cards,...(single?{decisionId:single.decisionId,kind:single.kind,choices:single.choices,question:single.question,...(single.facts?{facts:single.facts,factsVersion:single.factsVersion,binding:single.binding,intakeFingerprint:single.intakeFingerprint}:{}),...(single.stale?{stale:true}:{}),readiness:single.readiness}:{}),blockers:[...blockers,...(single?.blockers??[])],
    ...(authorization?{code:authorization.code,authorization:{status:authorization.status,code:authorization.code,reason:authorization.reason},missingKeys:authorization.missingKeys,suggestedItems:authorization.suggestedItems}:{}),...(safety?{writerSafety:safety}:{}),note:"查询完成，无任务变更；本次停止"}
}

// B（pre-phase3 §B）：e2eTemplate 物化——e2e 场景阶段首次派发前，任务无 packages 时按 policy 模板生成
// （journal 记 packages-planned，detail 附 source:"e2eTemplate"）；已 plan 不覆盖；非 e2e 场景跳过。
// 形状映射：packageId→id、outputRefs（artifact:e2e-design）→ writable（约定路径 e2e/<name>.md:<ref>）、completionCriteria→done。
async function ensureE2ePackages(task) {
  const state = deriveTask(task)
  const stageDef = task.workflow.stages.find((st) => st.id === state.stage)
  if (!stageDef || stageDef.teamScene !== 'e2e') return false
  if (Array.isArray(task.packages) && task.packages.length) return false
  const template = task.policy?.e2eTemplate
  if (!Array.isArray(template) || template.length === 0) return false
  let items = template.map((entry) => ({
    id: entry.packageId,
    writable: (entry.outputRefs ?? []).map((ref) => {
      const name = String(ref).replace(/^artifact:/, '')
      return 'e2e/' + name + '.md:' + name
    }),
    done: entry.completionCriteria ?? [],
    dependsOn: entry.dependsOn ?? [],
  }))
  if(refFormat(task.journal))items=preparePlanClauses(task,items,{kind:"e2e-template"}).plan
  await guardExecutionChange(task, intakeSnapshot({ task, roles: {}, packages: task.packages }), intakeSnapshot({ task, roles: {}, packages: items }))
  await appendEventsUnlocked(task, [{ type: 'packages-planned', detail: { packages: items.map((p) => p.id), items, source: 'e2eTemplate' } }])
  await atomicJson(path.join(task.root, 'packages.json'), { items })
  task.packages = items
  return true
}

// F1/F8 波身份：waveId 与 d 序号两个「全任务递增序号」均以 journal 内 dispatched 事件数为源（任务锁内推导，
// 不引入平行权威）；迁移后新号从 max(wvN)/max(dN) 接续。waveNum = max(dispatchedCount, maxWvN) + 1，
// 恒严格大于已赋最大值（B8/R1 断言语义；dispatchedCount >= 波数 >= maxWvN 为正常态，max 为损坏数据防御）。
// 同批次多派发共享一个 waveId；d 序号不承担幂等键职责（唯一性由随机后缀保证）。
function nextWaveIdentity(task) {
  const dispatchedCount = task.journal.filter((e) => e.type === "dispatched").length
  let maxWv = 0
  for (const e of task.journal) {
    const m = /^wv(\d+)$/.exec(e.detail?.waveId ?? "")
    if (m) maxWv = Math.max(maxWv, Number(m[1]))
  }
  return { waveId: `wv${Math.max(dispatchedCount, maxWv) + 1}`, dispatchSeq: dispatchedCount + 1 }
}

function dispatchedDetail(dispatch, wave, writable, extras = {}) {
  return {
    key: dispatch.key,
    kind: wave.kind,
    role: wave.role,
    round: dispatch.round,
    package: dispatch.package ?? null,
    continuation: dispatch.continuation,
    ...(dispatch.scope ? { scope: dispatch.scope } : {}),
    writable,...(dispatch.ownerSelectionRef?{ownerSelectionRef:dispatch.ownerSelectionRef}:{}),requires:dispatch.requires??[],failureOptions:dispatch.failureOptions??[],checkScopeOptions:dispatch.checkScopeOptions??[],...(dispatch.checkCatalog?{checkCatalog:dispatch.checkCatalog}:{}),...(dispatch.effect?{effect:dispatch.effect}:{}),...(dispatch.recheck?{recheck:dispatch.recheck}:{}),...(dispatch.repairFor?{repairFor:dispatch.repairFor}:{}),...(dispatch.retakeFor?{retakeFor:dispatch.retakeFor}:{}),...(dispatch.evidence?{evidence:dispatch.evidence}:{}),
    briefVersion:1, originSurface:extras.managedBy?"NativeBound":"Terminal",
    ...(extras.managedBy ? { managedBy: extras.managedBy } : {}),
    ...(extras.rebuildsFreshSession ? { rebuildsFreshSession: true } : {}),
    ...(extras.replacesSessionId ? { replacesSessionId: extras.replacesSessionId } : {}),
    ...(extras.expectedAgentId ? { expectedAgentId: extras.expectedAgentId } : {}),
    ...(extras.deterministicTargetId ? { deterministicTargetId: extras.deterministicTargetId } : {}),
    // B4：派单冻结阶段归属——旧 key 迟到重交（跨阶段）按原派单阶段提交，不伪装成当前新阶段事实
    ...(extras.stage ? { stage: extras.stage } : {}),
    // B3：评审/裁决派单冻结被审基线身份（reviewBaseline）
    ...(extras.reviewBaseline ? { reviewBaseline: extras.reviewBaseline } : {}),
    ...(dispatch.waveId ? { waveId: dispatch.waveId } : {}),
    ...(wave.causeDecisionId ? { causeDecisionId: wave.causeDecisionId, reworkAuthorizationId: wave.reworkAuthorizationId } : {}),
    // 新派发一律写 modelRef + 来源（package/roles）；历史 modelHint 只在读取时映射，不重写。
    ...(dispatch.modelRef ? { modelRef: dispatch.modelRef, modelSource: dispatch.modelSource ?? 'roles' } : {}),
    // §4.1 冻结派单正文与摘要：该 key 首次实际生成的派单正文（含全量变体）随 dispatched 事件
    // 冻结进 journal；在途重建与宿主对账以冻结正文核对，规则热更只影响后续新波。
    ...(dispatch.prompt ? { prompt: dispatch.prompt, promptDigest: sha256(dispatch.prompt) } : {}),
    ...(dispatch.continuation && dispatch.promptFull ? { promptFull: dispatch.promptFull, promptFullDigest: sha256(dispatch.promptFull) } : {}),
  }
}

// F9 当前待决卡选择（runTransition 渲染与 cmdDecide 处理共用同一函数，防两处取卡顺序分叉）：
// 未决 migrate 冲突卡优先于一切其他卡（derive 静止语义同源：迁移冲突未决时任务不推进、不渲染/不答其他卡），
// 否则取最早未决卡。返回 decision-issued 的 detail 对象（无待决卡 → null）。
function pendingDecisionDetail(journal) {
  const settled = new Set(journal.filter((e) => e.type === "decided").map((e) => e.detail.decisionId))
  const open = journal.filter((e) => e.type === "decision-issued").map((e) => e.detail)
  const migrate = open.find((d) => d?.migrate && !settled.has(d.decisionId))
  if (migrate) return migrate
  return open.find((d) => !settled.has(d.decisionId)) ?? null
}

// 规则库惰性读取（P3-5）：memberRulesText 只在"真正派发"与"在途重建"两个分支内按需调用——
// 任务不存在（归档卡）、终态幂等完成卡、awaiting-user 静止、advance/blocked 等非派发路径
// 零成员规则 I/O（每次调用按 role×teamScene 读取规则库三层目录，见 rules.mjs）。
// 无模块级缓存：每次派发/补发重新全量读取，保住"改规则文件即下次派发生效"的热变语义。
// 锁内执行权衡：本函数整体在任务锁（locks/task.lock，见 cmdDispatchPlan 的 withOwnerLock）内运行，
// 规则读取计入持锁时间——代价通过惰性控制在最小（仅派发/在途重建分支才读），
// 换取"判定与写入同锁"（复核修复原则）：注入规则的派单文本与 dispatched/journal 事实
// 在同一临界区内落盘，并发 run 不会出现规则内容与派发事实错位或读到半程覆盖层的竞态。
// 待决卡选择表（F5 四类僵局/返工/人工门/默认收敛；runTransition 签发与 runStatusCard 只读渲染共用）：
// 僵局卡对既有 converge-user choices 的扩展——「追加一轮」对僵局包会立即再判僵局（用户可见空转），不得沿用；
// blocked 卡用专用两选项「重派 respond（新绑定波）/ 结束任务」——不沿用「追加一轮」
// （extra-round 无派发路径、绑定波报告仍 blocked → 空转循环，实证修正）。
function maybeRoundLimit(card) {
  return card?.kind === "round-limit" || Boolean(card && !card.kind && !card.gateId && card.fingerprints && card.choices?.some((c) => c.grant === "extra-round"))
}

// 只略过正在回答的卡。其他卡仍可令任务静止；报告、计划和制品绑定都用当前事实重新计算。
function inspectRoundLimit(task, pending) {
  const journal = task.journal.filter((e) => !(e.type === "decision-issued" && e.detail?.decisionId === pending.decisionId))
  const state = deriveTask({ ...task, journal })
  if (state.next.pending || state.next.pendingDecisions?.length) return { prerequisite: true }
  const current = state.wave?.roundLimit
  if (!current || current.exhausted.some((row) => !row.instance)) return { stale: true }
  const artifactFingerprint = currentArtifactFpOf(task, state)
  const binding = { ...current, artifactFingerprint }
  if (pending.kind === "round-limit") return digestValue(pending.roundLimit) === digestValue(binding) ? { binding } : { stale: true }
  // 历史未决卡仅在原阶段、同一指纹且唯一耗尽包可核验时沿用原 ID；不按问句猜类型。
  const seq = task.journal.find((e) => e.type === "decision-issued" && e.detail?.decisionId === pending.decisionId)?.seq
  const reviewState = currentReviewFpOf(task, state, task.workflow, task.policy)
  const same = seq > current.stageEntrySeq && current.exhausted.length === 1 &&
    current.baselines.every(([, , , commit]) => commit != null && commit < seq) &&
    current.feedback.every(([, , commit]) => commit > 0 && commit < seq) &&
    !task.journal.some((e) => e.seq > seq && ["packages-planned", "re-planned", "packages-model-materialized"].includes(e.type)) &&
    humanDecisionFresh({ decided: pending.fingerprints, artifactFp: artifactFingerprint, ...reviewState })
  return same ? { binding } : { stale: true }
}

function roundLimitCard(detail) {
  return { kind: "round-limit", decisionId: detail.decisionId, question: detail.reason, choices: detail.choices, roundLimit: detail.roundLimit }
}

// 仅返回当前确有绑定、未写被验材料且明确获委派的签发者；不会从角色名或 accept 评审自动答卡。
function eligibleSigners(task,gateId,claims){
  const leadId=task.journal[0]?.detail.creation?.leadSession,authors=claims?.material?.flatMap(m=>m.authorRefs??[])??[]
  if(!leadId||!authors.length||authors.some(a=>a.proof!=="host-bound"))return []
  const registry=task.journal.findLast(e=>e.type==="registry-committed")?.detail.registry??task.registry
  return projectKeys(authorityView(task)).filter(k=>{
    if(k.state!=="active"||k.item.verb!=="signSeal"||k.item.resource.address.at(-1)!==gateId||authors.some(a=>a.bindingRef===k.holder.bindingRef))return false
    const checked=authorize(authorityView(task),{kind:'signSeal',actor:{...k.holder,proof:'host-bound'},target:stageResource(task,'gate',[gateId]),actualChoice:'accept',preHumanReady:true,authors,scope:signingScope(claims)})
    if(checked.status!=='allow'||!checked.keyUses.some(u=>u.keyId===k.keyId))return false
    if(k.holder.role==="Lead")return k.holder.bindingRef===leadId
    const d=task.journal.findLast(e=>e.type==="dispatched"&&e.detail.stageEntrySeq===stageEntrySeqOf(task.journal)&&registry?.mappings?.[e.detail.key]===k.holder.bindingRef)
    return d&&d.detail.role===k.holder.role.toLowerCase()&&!supersededKeys(task.journal).has(d.detail.key)&&!abortedKeys(task.journal).has(d.detail.key)
  }).map(k=>({role:k.holder.role,bindingRef:k.holder.bindingRef,humanGrantRef:k.batchId,keyId:k.keyId,grantSource:{by:"Human",issuedAt:k.issueSeq??task.journal.find(e=>e.type==="grant-issued"&&e.detail.batchId===k.batchId)?.seq,uses:k.item.validity.uses,remaining:k.remaining,until:k.item.validity.until}}))
}

function decisionChoicesFor({ state, human }) {
  if(state.wave.expertWait)return [{n:1,label:"结束任务",grant:"stop-task",desc:"按 partial 停止，保留当前有效制品；归档需另行授权"}]
  if (state.wave.kind === "round-limit") return [
    { n: 1, label: "追加一轮", desc: "每个列出的耗尽包各追加一轮，其他包额度不变", grant: "extra-round" },
    { n: 2, label: "结束任务", grant:"stop-task", desc: "以当前形态终止并归档" },
  ]
  const isStalemate = Array.isArray(state.next.reworkStalemate)
  const isBlocked = Boolean(state.next.reworkBlocked)
  return isStalemate
    ? [
        { n: 1, label: "接受现状", desc: "未修包按原内容过评审链（人工门需重新确认）", grant: "accept-as-is" },
        { n: 2, label: "仅重派未修包", desc: "新 respond 波绑定同一返工决定、只含未修包", grant: "rework-unfixed" },
        { n: 3, label: "结束任务", grant:"stop-task", desc: "以当前形态终止" },
      ]
    : isBlocked
      ? [
          { n: 1, label: "重派 respond", desc: "新 respond 波绑定同一返工决定、整波重派", grant: "rework-rerun" },
          { n: 2, label: "结束任务", grant:"stop-task", desc: "以当前形态终止" },
        ]
      : human
        ? [{ n: 1, label: "accept", grant:"accept-stage", desc: "接受本阶段交付" }, { n: 2, label: "rework", grant:"rework-stage", desc: "要求返工（回到 Owner 波次）" }]
        : [{ n: 1, label: "追加一轮", desc: "授权追加一轮自主收敛", grant: "extra-round" }, { n: 2, label: "结束任务", grant:"stop-task", desc: "以当前形态终止并归档" }]
}

// 派发前统一准备：意图确认门（§3.4）→ 角色初始化/迁移（§3.1/§7.1）→ 旧包 tier 物化（§3.3.1）。
// 返回 { roles } 或 { card }（已签发的等待/阻塞卡，调用方直接返回）。
async function prepareDispatch({ task, workflow, policy, state, projectRoot }) {
  // 顺序：角色初始化/迁移 → 旧包 tier 物化（配置事实先落盘）→ 意图确认门（卡面与指纹包含最终包模型）。
  // 这样拆包/自动模板只触发一次重签，而不是"确认后模型才物化"导致二次重签。
  checkIntakeFacts(task)
  const rolesInfo = await ensureRolesInitialized({ task, workflow, policy })
  if (rolesInfo.unresolved?.length) {
    return { card: modelResolutionCard({ task, state, error: {
      code: latestConfirmedIntake(task)?.snapshot ? "ROLES_UNRESOLVED" : "INTAKE_ROLES_UNRESOLVED",
      missingRoles: rolesInfo.unresolved,
      message: "角色模型未解析：" + rolesInfo.unresolved.join("、") + "（agents.json.roles 缺失或损坏，派发不猜默认模型）",
      recovery: "补齐 DSH 当前 profile 的 team-work-dsh.tiers（tw models 查看解析），再 tw roles --resolve 重建角色模型；无宿主终端由调用方通过 TW_DSH_CONFIG 提供快照。",
    } }) }
  }
  const materialized = await materializePackages({ task })
  if (materialized.error) return { card: modelResolutionCard({ task, state, error: materialized.error }) }
  const gate = await intakeGateCard({ task, workflow, state, projectRoot })
  if (gate) return { card: gate }
  return { roles: rolesInfo.roles }
}

function dispatchModelFor(task, roles, state, role, pkg) {
  const model = modelRefForDispatch(task, roles, role, pkg)
  if (!model.error) return model
  return {
    errorCard: modelResolutionCard({ task, state, error: {
      code: model.error,
      message: model.error === "PACKAGE_MODEL_UNRESOLVED"
        ? "包 " + (pkg ?? "(未命名)") + " 未固化 model，且 agents.json.roles.owner 缺失"
        : "角色 " + role + " 的模型未固化（agents.json.roles 缺失）",
      recovery: model.error === "PACKAGE_MODEL_UNRESOLVED"
        ? "tw plan 重新登记包级 model，或先 tw roles --resolve 初始化 roles.owner"
        : "tw roles --resolve 重建角色模型，或 tw roles --set " + role + "=<provider>/<model>[@<effort>] 显式指定",
    } }),
  }
}

function planMissingCard(task,state){
  const outputs=task.workflow.stages.find(s=>s.id===state.stage)?.outputs??[]
  return renderFailure({command:"dispatch-plan",code:"DISPATCH_INPUT_REQUIRED",message:state.next.reason??"本阶段尚未准备实际单 Owner 范围（实际产出类型："+(outputs.join("、")||"无")+"）。",task:task.name,stage:state.stage,status:"blocked",transition:"blocked",outputs})
}
async function runTransition({ projectRoot, name, workflow, policy, task, state, preparedRoles, managedBy = null }) {
  if(state.next.kind==='request-authority')return authorizationCard(task,state)



  if (state.next.kind === 'dispatch') {
    if (!state.next.wave) {
      // 门失败且非人工阻塞（如裁决/指纹失效且无法自动重派）：返回 blocker 卡（I5）
      const blockers = (state.gate?.blockers ?? state.next.hint ?? []).map((b2) => (typeof b2 === 'string' ? { message: b2, recovery: b2 } : b2))
      return { ok: true, task: name, stage: state.stage, status: 'blocked', next: 'none', blockers, transition: 'blocked' }
    }
    const wave = state.next.wave
    const stageDef = workflow.stages.find((st) => st.id === state.stage)
    // B5/§6.2：评审/裁决派单冻结前同步核验——磁盘字节与各包有效清单摘要不一致、或快照缺失/损坏时，
    // 不派发评审波（成员无法评审一个与登记不一致的基线），返回 blocker 卡与恢复指引（不再只记 warning）。
    if (wave.role === 'challenger' || wave.role === 'expert') {
      const verification = await verifyStageArtifacts(projectRoot, task, state.stage)
      if (!verification.ok) {
        return {
          ok: true, task: name, stage: state.stage, status: 'blocked', next: 'none', transition: 'blocked',
          blockers: verification.mismatches.map((m) => ({
            message: '磁盘内容与登记摘要不一致：' + (m.path ?? '?') + '（' + m.reason + '；期望 ' + (m.expected ?? '?') + (m.actual ? '，实际 ' + m.actual : '') + '）',
            recovery: '先以 tw restore --task '+name+' --path <路径> 预览实际可信源及覆盖影响；确有恢复授权、停写且用户确认后才用所选 source 和 --confirm。或依法确认刷新待审基线。',
          })),
        }
      }
    }
    const prepared = preparedRoles ? { roles: preparedRoles } : await prepareDispatch({ task, workflow, policy, state, projectRoot })
    if (prepared.card) return prepared.card
    const pkgItems = Array.isArray(task.packages) && task.packages.length ? task.packages : null
    // F1/F8：波身份与 d 前缀 key（d 消除旧 w 前缀与 wave 的歧义）；同批次共享一个 waveId
    const { waveId, dispatchSeq } = nextWaveIdentity(task)
    const newKey = () => 'd' + dispatchSeq + '-' + randomBytes(3).toString('hex')
    if (wave.role === 'owner') {
      const declarations=ownerDeclarations(task,wave)
      const decls=[]
      for(const {owner:o,selection} of declarations){
        if(selection.problem)throw fail("DISPATCH_INPUT_REQUIRED",selection.problem)
        await verifyWritablePaths(projectRoot,selection.range)
        decls.push({...o,key:newKey(),waveId,package:o.package??null,round:o.round??wave.round,continuation:o.continuation??false,writable:selection.writeNow,...(selection.ownerSelectionRef?{ownerSelectionRef:selection.ownerSelectionRef}:{})})
      }
      // 惰性：仅到达真正派发点才解析规则
      const rules = await memberRulesText({ projectRoot, workflow, teamScene: stageDef.teamScene, roles: ['owner'] })
      if(pkgItems)await assertDistinctResources(projectRoot,pkgItems.flatMap(p=>parseWritableScope(p.writable).map(w=>({owner:p.id,path:w.path}))))
      const cards = []
      for (const d of decls) {
        const model = dispatchModelFor(task, prepared.roles, state, 'owner', d.package)
        if (model.errorCard) return model.errorCard
        if (pkgItems) await verifyWritablePaths(projectRoot, pkgItems.find((pkg) => pkg.id === d.package)?.writable ?? [])
        cards.push(dispatchCard({ ...task, policy }, stageDef, wave, d, rules.get('owner') ?? "", model).dispatch)
      }
      // 已有会话换模型门：续派前检测首派与当前配置差异（§3.6），命中则停止并签发换模型卡。
      const fresh = await freshSessionGate({ task, state, cards })
      if (fresh.card) return fresh.card
      const preRegistry = await readRegistry(task)
      const preSafety=ownerWriterSafety(task,preRegistry,declarations)
      if (preSafety.required) {
        return {
          ok: true, task: name, stage: state.stage, status: 'blocked', next: 'none', transition: 'blocked',
          code: 'WRITER_SAFETY_UNKNOWN', writerSafety: preSafety,
          blockers: [{ message: '存在重叠的已作废旧写者，未证明其停写或撤权；未开单。', recovery: preSafety.recovery }],
        }
      }
      const excludedKeys = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
      const released = releasedKeys(task.journal, preRegistry)
      await appendEventsUnlocked(task, cards.map((card, index) => {
        const target = card.continuation
          ? resolveContinuationTarget({ journal: task.journal, agentMaps: preRegistry.mappings, excludedKeys, releasedSessionIds: released.sessionIds }, { key: card.key, role: card.role, package: card.package ?? null })
          : null
        const rebuildsFreshSession = Boolean(target && (target.kind === 'session-reset' || target.kind === 'released'))
        const detId = managedBy === 'dsh-dispatch' && (!card.continuation || rebuildsFreshSession) ? deterministicSessionId(name, card.key) : null
        return {
          type: 'dispatched',
          detail: dispatchedDetail(card, wave, decls[index].writable, {
            stage: state.stage,
            managedBy,
            rebuildsFreshSession,
            ...(target?.kind === 'found' && target.sessionId ? { expectedAgentId: target.sessionId } : {}),
            ...(target?.kind === 'released' ? { replacesSessionId: target.sessionId } : {}),
            ...(detId ? { deterministicTargetId: detId } : {}),
          }),
        }
      }))
      return { ok: true, task: name, stage: state.stage, status: 'working', next: 'dispatch', transition: 'dispatch', dispatch: cards[0], dispatches: cards, wave: { kind: wave.kind, role: wave.role, round: wave.round } }
    }
    const key = newKey()
    // 惰性：非 owner 派发同样只在派发点解析规则
    const model = dispatchModelFor(task, prepared.roles, state, wave.role, null)
    if (model.errorCard) return model.errorCard
    const rules = await memberRulesText({ projectRoot, workflow, teamScene: stageDef.teamScene, roles: [wave.role] })
    const card = dispatchCard({ ...task, policy }, stageDef, wave, { key, waveId, round: wave.round, continuation: wave.continuation, writable: [] }, rules.get(wave.role) ?? "", model)
    const fresh = await freshSessionGate({ task, state, cards: [card.dispatch] })
    if (fresh.card) return fresh.card
    const preRegistry = await readRegistry(task)
    const excludedKeys = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
    const released = releasedKeys(task.journal, preRegistry)
    const target = card.dispatch.continuation
      ? resolveContinuationTarget({ journal: task.journal, agentMaps: preRegistry.mappings, excludedKeys, releasedSessionIds: released.sessionIds }, { key: card.dispatch.key, role: card.dispatch.role, package: null })
      : null
    const rebuildsFreshSession = Boolean(target && (target.kind === 'session-reset' || target.kind === 'released'))
    // B3/§6.2：评审/裁决派单冻结被审各包的当前有效基线身份（reportId+ver）——
    // 评审交卷时锁内校验基线未变，旧 key 迟到重交形成新基线后旧评审派单不得把结论记到新基线上。
    const reviewBaseline = wave.role === 'challenger' || wave.role === 'expert'
      ? [...deliverBaselines({ journal: task.journal, reports: task.reports.filter((r) => r.stage === state.stage) }).entries()]
          .map(([baselinePkg, base]) => ({ package: baselinePkg, reportId: base.report.reportId, ver: base.report.ver ?? 1 }))
      : null
    const detId = managedBy === 'dsh-dispatch' && (!card.dispatch.continuation || rebuildsFreshSession) ? deterministicSessionId(name, card.dispatch.key) : null
    await appendEventsUnlocked(task, [{ type: 'dispatched', detail: dispatchedDetail(card.dispatch, wave, [], { stage: state.stage, managedBy, rebuildsFreshSession, ...(target?.kind === 'found' && target.sessionId ? { expectedAgentId: target.sessionId } : {}), ...(target?.kind === 'released' ? { replacesSessionId: target.sessionId } : {}), ...(detId ? { deterministicTargetId: detId } : {}), ...(reviewBaseline ? { reviewBaseline } : {}) }) }])
    return { ...card, dispatch: card.dispatch }
  }

  if (state.next.kind === "advance") {
    const transition=resolveTransition({ ...task, intent:authorizedEffectiveIntent(task), stageId:state.stage })
    if(transition.kind!=="advance")throw fail(transition.code??"WORKFLOW_EDGE_INVALID",transition.reason??"阶段不具备确定性正向边。")
    const edge=transition.edge
    const auth=requireAuthorized(task,advanceOperation(task,transition,state.gate?.passed===true))
    const base=currentConfirmedIntake(task),source={...base.accessSource,activationSeq:base.seq}
    const activation=successorActivation(task,transition,base.snapshot,source)
    if(activation){if(activation.packages.length)await validatePlanItems({task,workflow,policy,packagesJson:JSON.stringify(activation.packages),internal:true});else await verifyWritablePaths(projectRoot,activation.writable)}
    await appendEventsUnlocked(task,[...keyUseEvents(auth,"advance:"+stageEntrySeqOf(task.journal)),{type:"stage-advanced",detail:{from:state.stage,to:edge.to,outcome:edge.outcome,stageEntrySeq:stageEntrySeqOf(task.journal),route:transition.route,requires:state.gate.evidenceRefs??[],...(activation?{activation}:{})}}])
    return { ok: true, task: name, stage: edge.to, status: "working", next: "run", transition: "advance", note: `${state.stage} 门禁通过，进入 ${edge.to}` }
  }
  if (state.next.kind === "complete") {
    const auth=requireAuthorized(task,advanceOperation(task,{outcome:"complete"},state.gate?.passed===true))
    await appendEventsUnlocked(task,[...keyUseEvents(auth,"complete:"+stageEntrySeqOf(task.journal)),{type:"task-completed",detail:{stage:state.stage,requires:state.gate.evidenceRefs??[]}}])
    return { ok: true, task: name, stage: state.stage, status: "completed", transition:"complete",note:"任务完成；本次停止。" }
  }
  if (state.next.kind === 'wait-inflight') {
    // F3/F4：在途卡内嵌原派单全文（从 journal dispatched 事实重建）+ §7.3 兜底判定事实三字段；
    // 恢复入口 = dispatch 通道（tw-dispatch 按条目自动处置；无插件终端按 orchestration 规程手工补派）。
    const inflight = await inflightDispatches(projectRoot, task, state.stage) // 惰性：在途重建按需解析规则
    return {
      ok: true, task: name, stage: state.stage, status: 'working', next: 'wait', transition: 'wait-inflight',
      dispatchKey: state.next.dispatchKey,
      ...(state.next.waveId ? { waveId: state.next.waveId } : {}),
      wave: { kind: state.wave.kind, role: state.wave.role, round: state.wave.round },
      inflight,
      note: '波次 ' + state.wave.kind + '（' + state.wave.role + ' 轮次 ' + state.wave.round + '）已派发；在途派单（inflight 数组含 modelRef/expectedAgentId/registered 判定事实，可原样转发补派）：' + inflight.map((d) => d.key).join('、') + '。恢复：调 tw-dispatch（按条目自动等待/续派/补派）',
    }
  }

  if (state.next.kind === "await-decision") {
    // 阶段工作摘要（呈现素材）：分支内全部用户决定点（blocked 静止/路由/人工门/僵局/converge-user）
    // 共用——自带"这阶段做了什么"的人话事实（P4：runtime 从自有 reports/artifacts 推导），
    // Lead 不必翻任务目录；空摘要（如 blocked 静止单包无交付）自然省略字段。
    const progressText = stageProgress(task, state.stage)
    // blocked 静止卡（produce/respond 波，非 decision 卡）：不签发 decision-issued（无 decide 语义），
    // 恢复通道 = 扩权重派（入口在 dispatch 通道：tw plan 准备及实际恢复；
    // 多包先 tw plan 重拆）；重复推进幂等返回本卡。
    if (Array.isArray(state.next.produceBlocked)) {
      return {
        ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "re-scope", transition: "await-decision",
        blocked: state.next.produceBlocked, blockedPackages: blockedEvidenceOf(task, state.stage), question: state.next.reason,
        ...(progressText ? { progress: progressText } : {}),
        note: "任务静止等待用户：先核必要性和授权；用户给出明确方向后，Lead 用 tw plan --task " + name + " --resolve-blocked '{\"package\":\"<包>\",\"action\":\"retry\",\"reason\":\"<用户方向>\"}' --blocked-ref <blockedPackages 列出的 ref> 准备按包恢复卡（单 owner 省略 package），用户按卡片 decision-id 确认后该包解除 blocked（retry 需新范围再推进；remove 移出计划）；或决定结束。计划变更本身不解除任何 blocked；路径参数不代表产品授权",
      }
    }
    // 路由类 blocker 优先（E2E 实测缺陷修复）：gate 同时有路由未判定与人工门时，
    // 必须先出路由指引卡（走 tw route），不提前签发人工门决定——否则用户答完人工门
    // 又收到同样的人工门卡（路由仍悬空），死循环且指引缺失。
    const routeBlocker = (state.gate?.blockers ?? []).find((b) => b.route && b.awaitingUser)
    if (routeBlocker) {
      return {
        ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "route", transition: "await-route",
        route: routeBlocker.route,
        question: routeBlocker.requirement,
        fix: routeBlocker.recovery,
        ...(progressText ? { progress: progressText } : {}),
        note: "先做路由判定（tw route），完成后人工门卡才会出现",
      }
    }
    // B（返工终版 §二·B）：待决卡从 derive 静止化结果取（state.next.pending，与 runStatusCard/decide
    // 同源），渲染一律同钉账本 pending.reason/pending.choices——禁止重算 choices（防「渲染重算、
    // decide 用账本」两源错位：选项序号/文案漂移会让 decide 映射到错误语义）。
    // R3-6/§6.2.2：多卡静止（derive 省略单卡别名）时**直接返回全部现有待决卡**——落入下方首签
    // 分支会追加第三张 decision-issued（假门卡），重复推进不断生成多余卡。
    if (!state.next.pending && Array.isArray(state.next.pendingDecisions) && state.next.pendingDecisions.length > 1) {
      const firstOpen = pendingDecisionsOf({ journal: task.journal }).open[0]
      if (firstOpen) {
        return {
          ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision",
          ...await pendingCardLists(projectRoot, task, state.stage, state.next.pendingDecisions),
          ...(progressText ? { progress: progressText } : {}),
          note: "当前有多张待决卡（" + state.next.pendingDecisions.length + " 张）：用 --decision-id 指定实际答复的卡片；不签发新卡。",
        }
      }
    }
    const pending = state.next.pending ?? null
    // F6-3 签发锚点：人工门卡签发时绑定 {artifactFingerprint, reviewFingerprint} 快照；
    // F6-2 未决分支：签发指纹 vs 当前指纹，变化 → 作废旧卡（decided:superseded，只增不改）重签新卡。
    const currentArtifactFp = currentArtifactFpOf(task, state)
    const reviewState = currentReviewFpOf(task, state, workflow, policy)
    // 僵局/blocked/人工门/默认四类选择表（仅首签生成；重渲染一律用账本 pending.choices）
    const human = state.gate?.humanGate ?? state.next.gateId ?? null
    if (pending && maybeRoundLimit(pending)) {
      const checked = inspectRoundLimit(task, pending)
      if (checked.binding || pending.kind === "round-limit" && checked.prerequisite) {
        return { ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision", ...roundLimitCard(pending) }
      }
      // 旧样式确实是技术升级的仍用原卡；类型化额度卡失效后只作废自己。
      if (pending.kind === "round-limit" || deriveTask({ ...task, journal: task.journal.filter((event) => event.detail?.decisionId !== pending.decisionId) }).wave?.kind !== "converge-user") {
        await appendEventsUnlocked(task, [{ type: "decided", detail: { decisionId: pending.decisionId, disposition:"superseded", reason: "原额度卡无法与当前返工绑定" } }])
        return { transition: "re-sign" }
      }
    }
    if (!pending && state.wave.kind === "round-limit" && state.wave.roundLimit.exhausted.some((row) => !row.instance)) {
      // 历史只有包名时不推测连续性；以当前完整计划登记可核验起点，再重算卡片。
      await appendEventsUnlocked(task, [{ type: "re-planned", detail: { items: task.packages ?? [], source: "round-limit-baseline" } }])
      return { transition: "re-sign" }
    }
    const cardChoices = decisionChoicesFor({ state, human })
    if (pending) {
      if (isConfirmationKind(pending.kind) || pending.gateId === INTAKE_GATE || hasConfirmationFacts(pending)) return confirmationReceipt(projectRoot, task, pending)
      if (pending.migrate) {
        // F9 迁移冲突卡：渲染其签出时的 question/choices（不套用 cardChoices、不参与人工门指纹比对——
        // 卡面与 decide 校验同源，防误映射候选索引；优先于任何其他未决卡）
        return { ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision", decisionId: pending.decisionId, question: pending.reason, choices: pending.choices, note: "迁移冲突卡待决：decide 保留版本后任务恢复推进" }
      }
      if (isLegacyEscalationCard(pending)) {
        // 升档审批机制已删除：历史未决卡幂等收口（只增 decided:superseded），随后重推导。
        await appendEventsUnlocked(task, [{ type: "decided", detail: { decisionId: pending.decisionId, disposition:"superseded", reason: "升档审批机制已删除" } }])
        return { ok: true, task: name, stage: state.stage, status: "working", next: "dispatch", transition: "re-sign", note: "历史升档待决卡已收口（decided:superseded），正在按当前配置重新推导" }
      }
      if (pending.requiresFreshSession && pending.freshSessionFingerprint !== undefined) {
        // E2：换模型卡签发后配置变化 → 旧卡作废重签（避免 decide 把 intake/旧 fresh 选项错位）。
        const current = await currentFreshFingerprint(task, pending.requiresFreshSession)
        if (!current.fingerprint || current.fingerprint !== pending.freshSessionFingerprint) {
          await appendEventsUnlocked(task, [{ type: "decided", detail: { decisionId: pending.decisionId, disposition:"superseded", reason: "角色或包模型在换模型卡签发后变化，按当前配置重签" } }])
          return { ok: true, task: name, stage: state.stage, status: "working", next: "dispatch", transition: "re-sign", note: "换模型确认卡因配置变化已作废，正在按当前配置重新下发" }
        }
      }
      if (pending.gateId && pending.gateId !== INTAKE_GATE && !humanDecisionFresh({ decided: pending.fingerprints, artifactFp: currentArtifactFp, ...reviewState })) {
        // 指纹失效：作废旧卡（不删事实，只增 decided:superseded），落入下方重签
        await appendEventsUnlocked(task, [{ type: "decided", detail: { decisionId: pending.decisionId, disposition:"superseded", reason: "等待期评审链、制品或技术裁决要求已变化，卡片自动失效重签" } }])
        return { transition: "re-sign" }
      } else {
        // 已签发未失效：同钉渲染账本原卡（卡面=账本=decide 依据；再调 dispatch 返回同一张卡——签发幂等）
        // §6.2.2 多卡输出：pendingDecisions 全列表（机器消费），单卡别名保留
        if(pending.kind==="human-gate"&&!state.next.pendingDecisions?.length){
        const [card]=await describePendingCards(projectRoot,task,state.stage,[cardOf({detail:pending})])
        return {ok:true,task:name,stage:state.stage,status:"awaiting-user",next:"decide",transition:"await-decision",...card,...(progressText?{progress:progressText}:{})}
      }
      return { ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision", decisionId: pending.decisionId, kind: pending.kind,...(pending.expertWait?{expertWait:pending.expertWait}:{}), gateId: pending.gateId, question: pending.reason, choices: pending.choices, ...(Array.isArray(state.next.pendingDecisions) && state.next.pendingDecisions.length ? { pendingDecisions: await describePendingCards(projectRoot, task, state.stage, state.next.pendingDecisions), ...(blockedEvidenceOf(task, state.stage).length ? { blockedPackages: blockedEvidenceOf(task, state.stage) } : {}), ...(state.next.pendingDecisions.length > 1 ? { needsDecisionId: true } : {}) } : {}), ...(state.next.duplicateIssued?.length ? { duplicateIssued: state.next.duplicateIssued } : {}), ...(progressText ? { progress: progressText } : {}) }
      }
    }
    const decisionId = `dec-${randomBytes(3).toString("hex")}`
    const kind = state.wave.kind === "round-limit" ? "round-limit" : state.wave.technicalDecision ? "technical-review" : Array.isArray(state.next.reworkStalemate) ? "stalemate" : state.next.reworkBlocked ? "rework-blocked" : human ? "human-gate" : "converge"
    const roundLimit = kind === "round-limit" ? { ...state.wave.roundLimit, artifactFingerprint: currentArtifactFp } : null
    await appendEventsUnlocked(task, [{ type: "decision-issued", detail: {
      decisionId, kind, gateId: human, stage: state.stage, stageEntrySeq: stageEntrySeqOf(task.journal),
      ...(roundLimit ? { roundLimit } : {}),
      ...(state.wave.expertWait?{expertWait:state.wave.expertWait}:{}),
      ...(state.next.causeDecisionId ? { causeDecisionId: state.next.causeDecisionId } : {}),
      reason: state.next.reason ?? `人工门 ${human}：是否接受交付？`,
      choices: cardChoices,
      ...(kind==="human-gate"?{sealClaims:state.gate?.sealClaims,signers:eligibleSigners(task,human,state.gate?.sealClaims),defaultSigner:"Human"}:{}),
      fingerprints: { artifactFingerprint: currentArtifactFp, reviewFingerprint: reviewState.reviewFp, expertRequired: reviewState.expertRequired, ...(reviewState.executionFloor !== undefined ? { executionFloor: reviewState.executionFloor } : {}) },
      ...(Array.isArray(state.next.reworkStalemate) ? { reworkStalemate: state.next.reworkStalemate.map(String) } : {}),
      // 卡类型标记落账（derive 静止态透传给重签：blocked 卡重签须生成「重派 respond/结束」两选项，
      // 不得回退人工门默认选项）
      ...(state.next.reworkBlocked ? { reworkBlocked: true } : {}),
    } }])
    return { ok: true, task: name, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision", decisionId, kind, gateId: human,...(state.wave.expertWait?{expertWait:state.wave.expertWait}:{}),...(kind==="human-gate"?{sealClaims:state.gate?.sealClaims,defaultSigner:"Human",signers:eligibleSigners(task,human,state.gate?.sealClaims)}:{}), ...(roundLimit ? { roundLimit } : {}), question: state.next.reason ?? `人工门 ${human}：是否接受交付？`, choices: cardChoices, ...(progressText ? { progress: progressText } : {}) }
  }
  if(state.next.kind==="prepare-plan")return planMissingCard(task,state)
  if (state.next.kind === "blocked") {
    return { ok: true, task: name, stage: state.stage, status: "blocked", next: "none", transition: "blocked", blockers: [{ message: state.next.reason, recovery: state.next.reason }] }
  }
  return { ok: true, task: name, stage: state.stage, status: state.status, next: "run", transition: "none", gate: state.gate }
}

function issuedDetail(task, decisionId) {
  return task.journal.find((e) => e.type === "decision-issued" && e.detail?.decisionId === decisionId)?.detail
}

// 候选卡以其原恢复卡及实际候选计划重算，不与现行计划的指纹直接比较。
function candidateSnapshotOf(task, pending, info, open) {
  const auth = pending.recoveryAuthorization
  const recovery = open.find((c) => c.detail.decisionId === auth.decisionId && c.kind === "package-recovery")?.detail
  const rec = recovery?.recovery
  if (!rec || confirmationProblem(recovery) || !Array.isArray(rec.plan) || digestValue(rec.plan) !== auth.planDigest || rec.currentPlanDigest !== auth.currentPlanDigest ||
      digestValue(task.packages ?? null) !== auth.currentPlanDigest || info.fingerprint !== auth.currentFingerprint ||
      rec.intakeConfirmedAtIssue && !matchesAuthorization(task, info.fingerprint, rec.intakeConfirmedAtIssue)) return null
  const blocked = effectiveBlockedSetOf(task, currentStageOf(task.journal, task.scope)).get(recovery.package ?? null)
  if (!blocked || blocked.dispatchKey !== rec.dispatchKey || (blocked.ver ?? 1) !== (rec.reportVersion ?? 1)) return null
  return intakeSnapshot({ task, roles: info.roles, packages: rec.plan })
}

// 只读展示逐卡前提；最终允许与否仍由各自决定分支在锁内重核。
async function describePendingCards(projectRoot, task, stage, cards) {
  const open = pendingDecisionsOf({ journal: task.journal }).open
  const verification = await verifyStageArtifacts(projectRoot, task, stage)
  let info = null
  try { info = await intakeState(task) } catch {}
  const readBytes = await import("./persistence/file-artifact-repository.mjs")
  const baselines = deliverBaselines({ journal: task.journal, reports: task.reports.filter((r) => r.stage === stage) })
  return Promise.all((cards ?? []).map(async (card) => {
    const blockers = [...(card.blockers ?? [])]
    const detail = open.find((c) => c.detail.decisionId === card.decisionId)?.detail ?? {}
    if (staleExecutionCards(task).some((c) => c.detail.decisionId === card.decisionId)) blockers.push({ code: "STALE_EXECUTION_CONTRACT", message: "现行实质合同已变，须重新评审后签卡。" })
    if (confirmationProblem(detail)) return { ...card, task: task.name, readiness: "暂不能确认", stale: true, blockers }
    if (["artifact-refresh", "package-recovery", "human-gate"].includes(card.kind)) {
      for (const prerequisite of open.filter((c) => c.detail.decisionId !== card.decisionId && (c.detail.migrate || c.detail.gateId === INTAKE_GATE))) {
        blockers.push({ code: "PREREQUISITE", decisionId: prerequisite.detail.decisionId, message: "先处理迁移或意图确认卡" })
      }
    }
    if (card.kind === "intent") {
      const snapshot = info && (detail.recoveryAuthorization ? candidateSnapshotOf(task, detail, info, open) : info.snapshot)
      if (!snapshot || digestValue(snapshot) !== detail.intakeFingerprint) blockers.push({ code: "STALE_INTAKE", message: "意图或它绑定的候选恢复计划已变化；旧确认不可批准，请重新准备。" })
      else if (detail.facts?.mappingNotice) blockers.push({ code: "INTAKE_UNMAPPED", message: detail.facts.mappingNotice })
      else if (info && requiredRolesForTask(task, { useProposed: true }).some((role) => !info.roles[role])) blockers.push({ code: "INTAKE_ROLES_UNRESOLVED", message: "本任务所需角色模型未解析；先补齐配置。" })
    }
    if (card.kind === "human-gate" && !humanDecisionFresh({ decided: detail.fingerprints, artifactFp: currentArtifactFpOf(task, { stage }), ...currentReviewFpOf(task, { stage }, task.workflow, task.policy) })) blockers.push({ code: "STALE_HUMAN_GATE", message: "技术裁决要求、评审或制品已变化，须重新推导后签卡。" })
    if (card.kind === "round-limit") {
      const checked = inspectRoundLimit(task, detail)
      if (checked.prerequisite) blockers.push({ code: "PREREQUISITE", message: "先处理其余待决卡，再重验额度卡" })
      if (checked.stale) blockers.push({ code: "STALE_ROUND_LIMIT", message: "返工依据或包实例已变化；原卡不可追加额度" })
    }
    if (card.kind === "human-gate" && newSemantics(task.intent) && (!info || currentConfirmedIntake(task)?.fingerprint !== info.fingerprint)) blockers.push({ code: "INTAKE_UNCONFIRMED", message: "完整执行合同尚未核准，先确认实际意图与计划。" })
    if (card.kind === "human-gate" && !verification.ok) for (const mismatch of verification.mismatches) blockers.push({ code: "ARTIFACT_MISMATCH", ...mismatch })
    if(['artifact-refresh','package-recovery','package-edit'].includes(card.kind)){
      const pkg=detail.package??null,proposal=detail.refresh??detail.recovery
      if(!bindingCurrent(task,detail.resourceBinding,pkg,stageProjection(task)))blockers.push({code:'STALE_BINDING',message:'本卡实际资源版本或适用全局合同已变化。'})
      if(card.kind==='artifact-refresh'){
        const base=baselines.get(pkg)?.report
        if((base?.reportId??null)!==proposal.previousReportId||(base?.ver??null)!==proposal.previousVer)blockers.push({code:'STALE_REPORT',message:'此包基线版本已变化。'})
        const snapshot=currentConfirmedIntake(task)?.snapshot
        // 与确认时同一在途选择器；只是暂不能确认，不改变已签发候选或制造新卡。
        if(snapshot){const blocked=cardInflightBlocker(task,pkg,approvedRange(task,snapshot,pkg));if(blocked)blockers.push(blocked)}
        for(const f of proposal.files)try{if(digestBytes(await readStableArtifactBytes(projectRoot,f.path))!==f.digest)blockers.push({code:'CANDIDATE_CHANGED',path:f.path,message:'候选字节已变化'})}catch{blockers.push({code:'CANDIDATE_UNREADABLE',path:f.path,message:'候选无法稳定读取'})}
      }else{
        if(card.kind==='package-recovery'){const blocked=effectiveBlockedSetOf(task,stage).get(pkg)
          if(!blocked||blocked.dispatchKey!==proposal.dispatchKey||(blocked.ver??1)!==proposal.reportVersion)blockers.push({code:'STALE_BLOCKED',message:'本卡绑定的具体 blocked 报告已变化。'})}
        try{
          const plan=checkPackageChanges(task,proposal.delta),before=currentConfirmedIntake(task)?.snapshot
          if(before&&!sameValue(detail.authority?.grantChanges,packageGrantPreview(task,{...before,packages:plan},proposal.delta)))blockers.push({code:'STALE_GRANT_EFFECTS',message:'本卡实际钥匙增撤或其来源已变化，须取消并重新准备。'})
        }catch(error){blockers.push({code:'STALE_PLAN',message:error.message})}
      }
    }
    let signers
    if(card.kind==='human-gate'){
      const execution=executionContractOf(task),evaluation=gateCheck({...task,stageId:stage,intent:authorizedEffectiveIntent(task),artifactVerification:verification,executionFloor:execution.executionFloor,contractReady:execution.contractReady,allReports:task.reports})
      const replacing=open.find(c=>(c.detail.refresh?.replaces??c.detail.replaces)===card.decisionId)
      if(replacing)blockers.push({code:'PREREQUISITE',decisionId:replacing.detail.decisionId,message:'先处理指名替代原门的候选卡。'})
      signers=!blockers.length&&evaluation.preHumanReady&&sameValue(evaluation.sealClaims,detail.sealClaims)?eligibleSigners(task,detail.gateId,evaluation.sealClaims):[]
    }
    return { ...card, originalDigest:digestValue(detail), ...(card.kind==='human-gate'&&detail.sealClaims?{acceptanceReports:acceptanceReportFacts(task,detail.sealClaims)}:{}), ...(detail.requiresFreshSession?{requiresFreshSession:detail.requiresFreshSession}:{}), ...(signers!==undefined?{signers}:{}), ...(hasConfirmationFacts(detail) ? { task: task.name } : {}), readinessCode:blockers.some(b=>String(b.code).startsWith("STALE_")||b.code==="CANDIDATE_CHANGED")?"stale":blockers.length?"blocked":"revalidate",readiness: blockers.some((b) => String(b.code).startsWith("STALE_")||b.code==="CANDIDATE_CHANGED") ? "已失效" : blockers.length ? (hasConfirmationFacts(detail) ? "暂不能确认" : "blocked") : "确认时重验", blockers, ...(blockers.some((b) => b.decisionId) ? { blockedBy: blockers.filter((b) => b.decisionId).map((b) => b.decisionId) } : {}) }
  }))
}

// 结构前提已失效的卡单列；只读展示不作废，安全取消仍需使用该卡的 ID。
async function pendingCardLists(projectRoot, task, stage, cards) {
  const described = await describePendingCards(projectRoot, task, stage, cards)
  const stale = (card) => card.stale || card.blockers.some((blocker) => String(blocker.code).startsWith("STALE_")||blocker.code==="CANDIDATE_CHANGED")
  const staleDecisions = described.filter(stale).map((card) => ({ ...card, stale: true, readiness: "已失效" }))
  const blockedPackages = blockedEvidenceOf(task, stage)
  return { pendingDecisions: described.filter((card) => !stale(card)), ...(staleDecisions.length ? { staleDecisions } : {}), ...(blockedPackages.length ? { blockedPackages } : {}), needsDecisionId: needsExplicitDecisionId(described) }
}

// 准备回执可以突出本次签发卡；并存的实际待决卡全部按同一投影返回，不暗示队首可以快捷答复。
async function confirmationReceipt(projectRoot, task, detail, note) {
  const stage = currentStageOf(task.journal, task.scope)
  const lists = await pendingCardLists(projectRoot, task, stage, pendingDecisionsOf(task).open.map(cardOf))
  const card = [...lists.pendingDecisions, ...(lists.staleDecisions ?? [])].find((c) => c.decisionId === detail.decisionId) ?? cardOf({ detail })
  return { ok: true, task: task.name, status: "awaiting-user", next: card.stale && card.kind === "intent" ? "re-sign" : "decide", transition: "await-decision",
    ...card, stage, ...lists, ...(note ? { note } : {}) }
}

// 卡用途简述（多卡拒绝/列表展示用）
function cardPurpose(card) {
  const kind = card?.kind ?? card?.detail?.kind ?? (card?.gateId ? "human-gate" : "converge")
  if (kind === "artifact-refresh") return "刷新待审基线确认"
  if (kind === "package-recovery") return "按包解除 blocked 恢复确认"
  if (kind === "migrate") return "迁移冲突选择"
  if (kind === "intent") return "意图确认"
  if (kind === "round-limit") return "自主轮次上限"
  if (kind === "model-change") return "换模型确认"
  if (kind === "stalemate") return "返工僵局仲裁"
  if (kind === "rework-blocked") return "返工 blocked 仲裁"
  if (card.gateId) return "人工门 " + card.gateId
  return "用户决定"
}

// —— §6.2.1 刷新确认的单次原子提交（决定 + Lead 刷新报告 + 受影响旧门作废同一 journal 替换）——
async function decideRefreshCard({projectRoot,task,name,pending,picked,note,submitter,byKeys=false}){
  const refresh=pending.refresh,pkg=pending.package??null,stage=currentStageOf(task.journal,task.scope)
  if(picked.grant==='cancel-refresh'){
    await appendEventsUnlocked(task,[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:picked.grant,submittedBy:submitter}}]);return {ok:true,task:name,decisionId:pending.decisionId,choice:picked.label,next:'run'}
  }
  if(refresh.retake)return decideRetake({projectRoot,task,name,pending,picked,submitter})
  if(picked.grant!=='confirm-refresh'||!bindingCurrent(task,pending.resourceBinding,pkg,stageProjection(task)))throw fail('DECISION_STALE','刷新卡的具体资源或适用合同已变化；取消或重新准备。')
  await assertBindingConflictFree(projectRoot,task,pending)
  const baseline=stageProjection(task).material.get(pkg)?.report??null
  if((baseline?.reportId??null)!==refresh.previousReportId||(baseline?.ver??null)!==refresh.previousVer)throw fail('DECISION_STALE','本包基线版本已变化，不能把旧刷新应用到新版。')
  const snapshot=currentConfirmedIntake(task)?.snapshot
  if(!snapshot)throw fail('INTAKE_UNCONFIRMED','当前合同不能核验。')
  const range=approvedRange(task,snapshot,pkg)
  if(!writableIncludes(range,refresh.files.map(f=>({path:f.path,artifactKind:f.kind}))))throw fail('AUTH_KEY_REQUIRED','实际候选不在已授权写界内。')
  await assertCardWriters(task,pkg,range)
  const files=[]
  for(const f of refresh.files){const bytes=await readStableArtifactBytes(projectRoot,f.path);if(digestBytes(bytes)!==f.digest)throw fail('DECISION_STALE','刷新候选字节已变化：'+f.path);files.push({...f,bytes})}
  await assertDistinctResources(projectRoot,[...files.map(f=>({owner:pkg,path:f.path})),...stageProjection(task).material.values()].flatMap(x=>x.report?(x.report.package??null)===pkg?[]:x.report.files.map(f=>({owner:x.report.package??null,path:f.path})):[x]))
  const source=byKeys?null:{kind:'humanChoice',choiceRef:pending.decisionId,selection:choiceSelection(pending,picked),submittedBy:submitter}
  const auth=authorizeConfirmedEffect(task,{kind:'refresh',actor:lead(task),...materialReplacement(task,pkg,files,baseline)},source,byKeys,pending.authority)
  if(!sameValue(auth.requested,pending.authority.requested))throw fail('DECISION_STALE','实际刷新授权项与所呈卡不一致。')
  const dependencyBytes=await verifyArtifactBytes({projectRoot,files:evidenceFiles(task,pending.resourceBinding.requires),taskRoot:task.root})
  if(!dependencyBytes.ok)throw fail('DECISION_STALE','刷新所用下层依据字节暂不可核验；先恢复原版本。')
  const at=new Date().toISOString(),publicFiles=[]
  for(const {bytes,...f} of files){
    const snapshotRef='snapshots/'+f.digest+'.json',file=path.join(task.root,snapshotRef),old=await readJson(file,{allowMissing:true}).catch(()=>null)
    await atomicJson(file,{format:'bytes-v1',digestAlgorithm:BYTES_DIGEST_ALGORITHM,digest:f.digest,paths:[...new Set([...(old?.paths??[]),f.path])],path:f.path,encoding:'base64',data:bytes.toString('base64'),at})
    const check=await readSnapshotBytes(task.root,snapshotRef,f.digest,BYTES_DIGEST_ALGORITHM)
    if(!check||digestBytes(check)!==f.digest)throw fail('STATE_CORRUPT','刷新快照写后核验失败：'+f.path)
    publicFiles.push({...f,snapshotRef})
  }
  const reportId='refresh-'+pending.decisionId,payload={outcome:'delivered',summary:'用户确认的待审刷新：'+refresh.reason,paths:publicFiles.map(f=>f.path),checks:[]},author=boundActor(task)??actorRef(taskInstanceOf(task),'Lead','terminal-reported','caller-reported')
  const authorRefs=[...(baseline?.authorRefs??[]),author].filter((a,i,rows)=>rows.findIndex(x=>sameValue(a,x))===i)
  const report={reportId,dispatchKey:null,role:'owner',kind:'deliver',package:pkg,stage,stageEntrySeq:stageEntrySeqOf(task.journal),packageLife:packageLives(task.journal,stageEntrySeqOf(task.journal)).get(pkg)?.life,ver:1,round:projectRounds(task).get(pkg)??0,origin:'user-authorized-lead-refresh',effect:'publishMaterial',author:'lead',authorRefs,requires:[...stageInputs(task),...(task.packages?.find(p=>p.id===pkg)?.dependsOn??[]).map(id=>stageProjection(task).material.get(id)?.report).filter(Boolean).map(r=>reportEvidence(task,r))],files:publicFiles,payload,payloadDigest:digestValue(payload),outcome:'delivered',decisionId:pending.decisionId,at}
  report.source=source??{kind:'permission',keyUses:auth.keyUses}
  report.authorizedEffects=auth.requested
  if(byKeys)delete report.decisionId
  const events=byKeys?[]:[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:picked.grant,refresh:{reportId},authorizedEffects:auth.requested,submittedBy:author}}]
  events.push({type:'report-committed',detail:report},...keyUseEvents(auth,reportId))
  if(refresh.replaces)events.push({type:'decided',detail:{decisionId:refresh.replaces,disposition:"superseded",reason:'Human 确认替代刷新待审基线'}})
  await appendEventsUnlocked(task,events)
  await atomicJson(path.join(task.root,'reports',reportId+'.json'),report)
  if(!byKeys)await atomicJson(path.join(task.root,'decisions.json'),{items:[...task.decisions,events[0].detail]})
  await atomicJson(path.join(task.root,'artifacts.json'),{items:refreshArtifactsAfter(task,{stage,pkg,files:publicFiles,reportId}),journalSeq:task.journal.length})
  return {ok:true,task:name,decisionId:pending.decisionId,choice:picked.label,refresh:{reportId,package:pkg,files:publicFiles,supersededCards:refresh.replaces?[refresh.replaces]:[]},next:'run'}
}
// 卡只约束真正的依赖和写集合；物理路径在准备、确认两次重验，不持久化机器 inode。
function bindingInputs(task,pkg,projection=stageProjection(task)){
  return [...projection.inputs,...(task.packages?.find(p=>p.id===pkg)?.dependsOn??[]).map(id=>projection.material.get(id)?.report).filter(Boolean).map(r=>reportEvidence(task,r))]
}
function withAuthorityBinding(task,binding,authority){
  const finite=new Set(projectKeys(authorityView(task)).filter(k=>k.item.validity.uses!=null).map(k=>k.keyId)),ids=new Set((authority.keyUses??[]).flatMap(u=>u.parentChain).filter(id=>finite.has(id)))
  return {...binding,writes:[...binding.writes,...[...ids].map(id=>stageResource(task,'budget',['key',id]))]}
}
function withEvidenceReads(task,binding){
  const life=String(stageEntrySeqOf(task.journal))
  const paths=evidenceFiles(task,binding.requires??[]).map(f=>resourceRef(taskInstanceOf(task),'file',[f.path],life))
  return {...binding,reads:[...binding.reads,...paths]}
}
async function conflictOf(projectRoot,binding,pending){
  const direct=cardConflict(binding,pending)
  if(direct)return direct
  const paths=rows=>rows.filter(r=>['file','tree'].includes(r.type))
  const cache=new Map(),inspect=async r=>{const p=r.address[0];if(!cache.has(p))cache.set(p,await inspectWritableIdentity(projectRoot,p));return cache.get(p)}
  const overlap=async(a,b)=>{
    for(const left of paths(a))for(const right of paths(b))if(writableIdentityOverlap(await inspect(left),await inspect(right)))return true
    return false
  }
  for(const card of pending){const other=card.detail?.resourceBinding;if(!other)continue
    if(await overlap(binding.writes,[...other.reads,...other.writes])||await overlap(binding.reads,other.writes))return card.detail.decisionId
  }
  return null
}
async function assertBindingConflictFree(projectRoot,task,pending){
  const conflict=await conflictOf(projectRoot,pending.resourceBinding,pendingDecisionsOf(task).open.filter(c=>c.detail.decisionId!==pending.decisionId))
  if(conflict)throw fail('DECISION_PENDING','实际资源与待决卡 '+conflict+' 冲突；不能确认当前卡。')
}
function approvedRange(task,snapshot,pkg){return pkg===null?parseWritableScope(stageWritable(snapshot,task.scope.entry,currentStageOf(task.journal,task.scope))??[]):parseWritableScope(snapshot.packages.find(p=>p.id===pkg)?.writable??[])}
function cardInflightBlocker(task,pkg,range){
  const affected=(inflightBatch(task)?.open??[]).filter(d=>d.role!=='owner'||(d.package??null)===pkg||(d.writable??[]).some(w=>range.some(r=>writablePathsOverlap(w.path,r.path))))
  if(!affected.length)return null
  return {code:affected.some(d=>d.role!=='owner')?'REVIEW_INFLIGHT':'USAGE',dispatchKeys:affected.map(d=>d.key),message:'受影响的真实派单仍在途；等其安全完结或按原规则作废并核实停写。'}
}
async function assertCardWriters(task,pkg,range){
  const blocked=cardInflightBlocker(task,pkg,range)
  if(blocked)throw fail('USAGE',blocked.message,{issues:[{rule:'refresh-inflight'}]})
  const registry=await readRegistry(task)
  if(registry.corrupt||writerSafetyOf(task,registry,range).required)throw fail('WRITER_SAFETY_UNKNOWN','不能证明受影响旧写者已停；保持原事实。')
}
// 刷新后 items 预计算：本阶段该包清单整体替换为刷新 files；其他包与其他阶段条目保留。
function refreshArtifactsAfter(task, { stage, pkg, files, reportId }) {
  const items = task.artifacts.items.filter((i) => i.stage !== stage)
  const stageItems = task.artifacts.items.filter((i) => i.stage === stage)
  for (const item of stageItems) {
    const owner = item.package ?? null
    if (owner === (pkg ?? null)) continue // 该包整体替换
    items.push(item)
  }
  for (const f of files) {
    items.push({ path: f.path, digest: f.digest, digestAlgorithm: f.digestAlgorithm, kind: f.kind, stage, ...(pkg != null ? { package: pkg } : {}), reportRef: reportId, snapshotRef: f.snapshotRef })
  }
  return items
}

// —— §6.3 package-recovery 确认：按卡绑定解除该包 blocked（+ 如有候选计划一并原子提交）——
const changesPackageResources=delta=>delta.changes.length>0||Boolean(delta.topology)
function packageEditOperation(task,rec){
  const changes=[],scopes={}
  function add(path,before,after){const r=stageResource(task,'contract',path);changes.push(r);scopes[itemScopeKey('changeContract',r)]={before,after}}
  for(const c of rec.delta.changes){add(['package',c.id],c.before,c.after);if(!sameValue(c.before?.writable,c.after?.writable))add(['writable',c.id],c.before?.writable??null,c.after?.writable??null)}
  if(rec.delta.topology)add(['topology'],rec.delta.topology.before,rec.delta.topology.after)
  for(const c of rec.scopeChanges??[])add(['check-scope',c.failureRef.reportId,String(c.failureRef.ver),checkRefIdentity(c.failureRef)],c.before,c.after)
  return {kind:'changeContract',actor:lead(task),changes,scopes}
}
function recoveryOperation(task,pkg,rec){
  const target=stageResource(task,'blocked',[rec.dispatchKey,String(rec.reportVersion)],pkg),edit=packageEditOperation(task,rec)
  edit.scopes[itemScopeKey('recover',target)]={action:rec.action,reason:rec.reason,blockedRef:{reportId:rec.dispatchKey,ver:rec.reportVersion}}
  return {...edit,kind:'recoverBlocked',target}
}
// 只有实际受影响的包、其路径、依赖和共享拓扑才参与守卫，旁包的恢复卡不因此被全表冻结。
async function guardPackageEdit(projectRoot,task,before,after,delta){
  const affected=new Set(delta.changes.map(c=>c.id))
  if(delta.topology)for(const row of [...delta.topology.before,...delta.topology.after])affected.add(row.id)
  const oldRange=id=>approvedRange(task,before,id),newRange=id=>approvedRange(task,after,id)
  const inflight=inflightBatch(task)
  if(inflight?.open.some(d=>d.role!=='owner'||affected.has(d.package??null)))throw fail('PLAN_REJECTED','实际受影响资源仍有在途派发；先等待或安全退役。')
  for(const id of affected){
    const c=delta.changes.find(row=>row.id===id)
    const semantic=c?['writable','done','dependsOn'].some(k=>!sameValue(c.before?.[k],c.after?.[k])):Boolean(delta.topology)
    if(semantic||delta.topology)await assertCardWriters(task,id,[...oldRange(id),...newRange(id)])
  }
  for(const [id,base] of stageProjection(task).material){
    if(!writableIncludes(newRange(id),(base.report.files??[]).map(f=>({path:f.path,artifactKind:f.kind}))))throw fail('PLAN_REJECTED','本次变更会使当前有效制品失去原合法归属：'+(id??'单 Owner'))
  }
  await assertDistinctResources(projectRoot,after.packages.flatMap(p=>parseWritableScope(p.writable).map(w=>({owner:p.id,path:w.path}))))
}
// Human 的真实答复补本次所欠项；对已授的实际效果仍按原父预算核清并扣账。
function authorizeConfirmedEffect(task,operation,source,byKeys=false,planned=null){
  const current=authorize(authorityView(task),operation)
  if(current.status==='blocked')throw fail(current.code,current.reason)
  if(planned&&(!sameValue(current.missing??[],planned.missing)||!sameValue(current.keyUses??[],planned.keyUses)))throw fail('DECISION_STALE','卡中已有的权限来源或余量已经变化；须重新准备实际待授项。')
  if(byKeys)return requireAuthorized(task,operation)
  const direct=requireAuthorized(task,{...operation,actor:human(task),humanChoice:source})
  return {...direct,keyUses:current.keyUses??[],humanGranted:current.missing??[]}
}
function packageGrantPlan(task,after,delta,events=[{type:'package-resources-committed',detail:{delta}}]){
  const view={...task,packages:after.packages,journal:[...task.journal,...events.map((e,i)=>({...e,seq:task.journal.length+i+1}))]},spec=effectiveAccessSpec(view,after),rows=expandAccess(view,after),effects=grantEffects(view,rows,spec)
  const preview=packageGrantPreviewValue(view.journal,stageEntrySeqOf(task.journal),delta,effects)
  return {preview,view,rows,spec,effects}
}
function packageGrantPreview(task,after,delta){return packageGrantPlan(task,after,delta).preview}
function checkedPackageGrantEvents(task,after,delta,events,pending,source){
  const planned=packageGrantPlan(task,after,delta,events)
  if(!sameValue(pending.authority.grantChanges,planned.preview))throw fail('DECISION_STALE','本卡所示实际钥匙增撤或其来源已变化；必须重新准备，未提交任何效果。')
  return grantEvents(planned.view,planned.rows,source,planned.spec,planned.effects)
}
const hasGrantChanges=preview=>Object.values(preview).some(rows=>rows.length>0)
function describeAuthority(task,operation){
  const auth=authorize(authorityView(task),operation)
  if(auth.status==='blocked')throw fail(auth.code,auth.reason)
  return {requested:auth.requested??auth.missing,missing:auth.missing??[],keyUses:auth.keyUses??[]}
}
async function decidePackageRecoveryCard({projectRoot,task,name,pending,picked,note,sourceOverride=null,submitter=null,byKeys=false,direction=null}){
  const rec=pending.recovery,pkg=pending.package??null,stage=currentStageOf(task.journal,task.scope)
  if(picked.grant==='cancel'){
    await appendEventsUnlocked(task,[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:'cancel',submittedBy:submitter}}]);return {ok:true,task:name,decisionId:pending.decisionId,choice:picked.label,next:'run'}
  }
  if(picked.grant!==rec.action||!bindingCurrent(task,pending.resourceBinding,pkg,stageProjection(task)))throw fail('DECISION_STALE','恢复目标资源版本已变化；重新准备本卡。')
  await assertBindingConflictFree(projectRoot,task,pending)
  const dependencyBytes=await verifyArtifactBytes({projectRoot,files:evidenceFiles(task,pending.resourceBinding.requires),taskRoot:task.root})
  if(!dependencyBytes.ok)throw fail('DECISION_STALE','恢复所用的直接依据字节暂不可核验；先恢复原版本。')
  const current=effectiveBlockedSetOf(task,stage).get(pkg)
  if(!current||current.dispatchKey!==rec.dispatchKey||(current.ver??1)!==rec.reportVersion)throw fail('DECISION_STALE','被绑定的实际 blocked 报告已变化。')
  const before=currentConfirmedIntake(task)?.snapshot
  if(!before)throw fail('INTAKE_UNCONFIRMED','当前合同有未获准的修改；先依法核对。')
  const plan=checkPackageChanges(task,rec.delta),after={...before,packages:plan}
  const scopeChanges=validateScopeChanges(rec.scopeChanges??[],stageProjection(task),before,after)
  if(scopeChanges.length)after.intent={...before.intent,checkScopeChanges:[...(before.intent.checkScopeChanges??[]),...scopeChanges]}
  if(plan.length)delete after.firstWritable
  if(changesPackageResources(rec.delta)){
    await validatePlanItems({task,workflow:task.workflow,policy:task.policy,packagesJson:JSON.stringify(plan),internal:true})
    await guardPackageEdit(projectRoot,task,before,after,rec.delta)
  }else await assertCardWriters(task,pkg,approvedRange(task,before,pkg))
  let source=sourceOverride??(!byKeys?{kind:'humanChoice',choiceRef:pending.decisionId,selection:choiceSelection(pending,picked),submittedBy:submitter}:null)
  const auth=authorizeConfirmedEffect(task,recoveryOperation(task,pkg,rec),source,byKeys,pending.authority)
  if(byKeys)source={kind:'permission',keyUses:auth.keyUses}
  if(!sourceOverride&&!sameValue(auth.requested,pending.authority.requested))throw fail('DECISION_STALE','实际恢复授权项与所呈卡不一致。')
  const events=sourceOverride||byKeys?[]:[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:picked.grant,authorizedEffects:auth.requested,submittedBy:submitter}}]
  if(changesPackageResources(rec.delta)||scopeChanges.length)events.push({type:'package-resources-committed',detail:{...(pending.clausePreparation?{clausePreparation:pending.clausePreparation}:{}),delta:rec.delta,source,scopeChanges,resourceBinding:pending.resourceBinding,authorizedEffects:auth.requested,grantChanges:pending.authority.grantChanges}})
  for(const change of scopeChanges)events.push({type:"check-scope-changed",detail:{...change,change,source,changeId:"scope-"+randomBytes(8).toString("hex")}})
  events.push({type:'blocked-resolved',detail:{package:pkg,dispatchKey:rec.dispatchKey,reportVersion:rec.reportVersion,action:rec.action,source,decisionId:byKeys?null:pending.decisionId??null,...(pending.recoveryRequest?{recoveryRequest:pending.recoveryRequest,resultPlan:plan,stageEntrySeq:stageEntrySeqOf(task.journal),targetLife:packageLives(task.journal,stageEntrySeqOf(task.journal)).get(pkg)?.life??null,resourceBinding:pending.resourceBinding,...(sourceOverride&&direction?{recoveryDirection:direction}:{})}: {})}},...keyUseEvents(auth,'recover:'+rec.dispatchKey+'#'+rec.reportVersion))
  events.push(...checkedPackageGrantEvents(task,after,rec.delta,events,pending,source))
  if(!sourceOverride&&direction){const related=packageRelatedPreparation(task,after,direction);if(related)events.push(related)}
  await appendEventsUnlocked(task,events)
  if(changesPackageResources(rec.delta))await atomicJson(path.join(task.root,'packages.json'),{items:plan})
  if(scopeChanges.length)await atomicJson(path.join(task.root,'intent.json'),{...task.intent,checkScopeChanges:[...(task.intent.checkScopeChanges??[]),...scopeChanges]})
  return {ok:true,task:name,decisionId:byKeys?null:pending.decisionId??null,choice:picked.label,package:pkg,action:rec.action,next:'run',note:'仅已确认的资源及目标解阻已在同一批提交；其他待决卡不受无关变化影响。'}
}

async function commitPackageEdit({projectRoot,task,name,pending,picked,submitter,sourceOverride=null,byKeys=false}){
  if(picked.grant==='cancel'){
    await appendEventsUnlocked(task,[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:'cancel',submittedBy:submitter}}]);return {ok:true,task:name,decisionId:pending.decisionId,choice:picked.label,next:'run'}
  }
  const rec=pending.recovery,projection=stageProjection(task)
  if(picked.grant!=='edit'||!bindingCurrent(task,pending.resourceBinding,null,projection))throw fail('DECISION_STALE','实际包资源或适用合同已变化，请重新准备。')
  await assertBindingConflictFree(projectRoot,task,pending)
  const before=currentConfirmedIntake(task)?.snapshot;if(!before)throw fail('INTAKE_UNCONFIRMED','先确认未落实的合同资源。')
  const plan=checkPackageChanges(task,rec.delta),after={...before,packages:plan}
  const scopeChanges=validateScopeChanges(rec.scopeChanges??[],projection,before,after)
  if(scopeChanges.length)after.intent={...before.intent,checkScopeChanges:[...(before.intent.checkScopeChanges??[]),...scopeChanges]}
  if(plan.length)delete after.firstWritable
  await validatePlanItems({task,workflow:task.workflow,policy:task.policy,packagesJson:JSON.stringify(plan),internal:true})
  await guardPackageEdit(projectRoot,task,before,after,rec.delta)
  let source=sourceOverride??(!byKeys?{kind:'humanChoice',choiceRef:pending.decisionId,selection:choiceSelection(pending,picked),submittedBy:submitter}:null)
  const auth=authorizeConfirmedEffect(task,packageEditOperation(task,rec),source,byKeys,pending.authority)
  if(!sameValue(auth.requested,pending.authority.requested))throw fail('DECISION_STALE','本次实际合同效果不等同已展示的版本。')
  if(byKeys)source={kind:'permission',keyUses:auth.keyUses}
  const events=sourceOverride||byKeys?[]:[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:picked.grant,submittedBy:submitter,authorizedEffects:auth.requested}}]
  events.push({type:'package-resources-committed',detail:{...(pending.clausePreparation?{clausePreparation:pending.clausePreparation}:{}),delta:rec.delta,source,scopeChanges,resourceBinding:pending.resourceBinding,authorizedEffects:auth.requested,grantChanges:pending.authority.grantChanges}})
  for(const change of scopeChanges)events.push({type:'check-scope-changed',detail:{...change,change,source,changeId:'scope-'+randomBytes(8).toString('hex')}})
  events.push(...keyUseEvents(auth,'package-edit:'+pending.decisionId))
  // 与恢复卡共用同一效果重验：未改变钥匙及消费不动。
  events.push(...checkedPackageGrantEvents(task,after,rec.delta,events,pending,source))
  await appendEventsUnlocked(task,events)
  await atomicJson(path.join(task.root,'packages.json'),{items:plan})
  if(scopeChanges.length)await atomicJson(path.join(task.root,'intent.json'),{...task.intent,checkScopeChanges:[...(task.intent.checkScopeChanges??[]),...scopeChanges]})
  return {ok:true,task:name,changed:true,replanned:true,decisionId:pending.decisionId,choice:picked.label,packages:plan.map(p=>({id:p.id,model:p.model,dependsOn:p.dependsOn??[],done:p.done,writable:p.writable})),next:'run'}
}
// 补充原话只关联本次实际槽/候选，不把同计划重试变成另一次合同授权。
function packageRelatedPreparation(task,snapshot,direction){return direction?.quote?intentPreparation(task,snapshot,snapshot,direction,()=>false):null}
async function preparePackageEdit({projectRoot,task,name,persisted,before,direction,checkScopeChanges,clausePreparation,replayedEffect}){
  const projection=stageProjection(task),delta=packageChanges(task,persisted),after={...before,packages:persisted}
  if(replayedEffect){
    const related=packageRelatedPreparation(task,before,expandDirectionClauses(direction,before,clausePreparation))
    if(related)await appendEventsUnlocked(task,[related])
    return {ok:true,task:name,changed:false,idempotent:true,replay:true,...(replayedEffect.detail.source?.choiceRef?{decisionId:replayedEffect.detail.source.choiceRef}:{}),packages:persisted,next:'dispatch'}
  }
  const scopeChanges=checkScopeChanges===undefined?[]:proposeScopeChanges(checkScopeChanges,projection,before,after)
  if(!changesPackageResources(delta)&&!scopeChanges.length){const related=packageRelatedPreparation(task,before,expandDirectionClauses(direction,before,clausePreparation));if(related)await appendEventsUnlocked(task,[related]);return {ok:true,task:name,changed:false,packages:persisted,next:'dispatch'}}
  if(scopeChanges.length)after.intent={...before.intent,checkScopeChanges:[...(before.intent.checkScopeChanges??[]),...scopeChanges]}
  await guardPackageEdit(projectRoot,task,before,after,delta)
  direction=expandDirectionClauses(direction,after,clausePreparation)
  const rec={action:'edit',delta,scopeChanges},stage=projection.stage,authority=describeAuthority(task,packageEditOperation(task,rec)),grantChanges=packageGrantPreview(task,after,delta)
  authority.grantChanges=grantChanges;authority.permissionClaims=permissionClaimRows(task,grantChanges)
  let binding=withAuthorityBinding(task,withEvidenceReads(task,recoveryBinding(task,null,delta,null,projection,projection.inputs)),authority)
  for(const row of scopeChanges){const ref=stageResource(task,'contract',['check-scope',row.failureRef.reportId,String(row.failureRef.ver),checkRefIdentity(row.failureRef)]);binding.writes.push(ref)}
  const open=pendingDecisionsOf(task).open,matched=open.find(c=>c.kind==='package-edit'&&sameValue(c.detail.recovery,rec)&&sameValue(c.detail.resourceBinding,binding)&&sameValue(c.detail.authority,authority))
  if(matched){const related=packageRelatedPreparation(task,after,direction);if(related)await appendEventsUnlocked(task,[related]);return confirmationReceipt(projectRoot,task,matched.detail)}
  const conflict=await conflictOf(projectRoot,binding,open);if(conflict)throw fail('DECISION_PENDING','本次实际包资源与待决卡 '+conflict+' 冲突。')
  const detail={protocol:PROTOCOL,kind:'package-edit',authority,...(clausePreparation?{clausePreparation}:{}),decisionId:'pe-'+randomBytes(5).toString('hex'),gateId:null,stage,recovery:rec,resourceBinding:binding,choices:[{n:1,label:'确认包资源变更',grant:'edit',desc:'提交所示资源的完整新值与实际必要权限，不解阻其他包'},{n:2,label:'取消',grant:'cancel',desc:'只结束本候选，不修改任何包与其他卡'}]}
  const claim={changes:delta.changes.map(c=>({id:c.id,after:c.after})),topology:delta.topology?.after??null,scopeChanges,...(hasGrantChanges(grantChanges)?{grantChanges}:{})}
  // 原话须完整覆盖本次真实变化；兼用现有逐项认领，不用整表指纹批准旁包。
  const proposed={action:'packageEdit',slots:intentObligations(before,after),adjustments:scopeChanges.map(scopeChangeClaim),grants:grantChanges}
  const covered=direction&&proposed.slots.every(o=>matchesClaim(o,directionClaims(direction).get(o.field),after))&&matchPermissionClaims(authority.permissionClaims,direction.fields.permissionClaims)
  if(covered)return commitPackageEdit({projectRoot,task,name,pending:detail,picked:detail.choices[0],sourceOverride:{kind:'caller-reported',quote:direction.quote,claim}})
  if(!authority.missing.length&&!hasGrantChanges(grantChanges))return commitPackageEdit({projectRoot,task,name,pending:detail,picked:detail.choices[0],byKeys:true})
  freezeConfirmationFacts(detail,{title:'确认实际包资源变更',stage,target:delta.changes.map(c=>c.id).join('、')||'实质义务',effect:rec,resourceBinding:binding,authority})
  const related=packageRelatedPreparation(task,after,direction)
  await appendEventsUnlocked(task,[{type:'decision-issued',detail},...[related].filter(Boolean)]);return confirmationReceipt(projectRoot,task,detail)
}

function effectiveBlockedSetOf(task, stageId) {
  return effectiveBlockedSet({ journal: task.journal, reports: task.reports.filter((r) => r.stage === stageId), packages: Array.isArray(task.packages) && task.packages.length ? task.packages : null })
}

async function cmdDecide({ projectRoot, name, choice, note, decisionId, direction, delegated=false }) {
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  return withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy })
    checkIntakeVersion(task)
    const actual=boundActor(task)
    if(delegated&&!actual)throw fail("SEAL_SIGNER_UNRESOLVED","代理签发需要实际宿主会话绑定；当前调用保留 Human 本人确认。")
    if(invocation()?.caller&&(!actual||actual.role!=="Lead")&&!delegated)throw fail("AUTH_ACTOR_INVALID","成员的实际选择不能冒充 Human 用户确认。")
    const submitter=actual??actorRef(taskInstanceOf(task),"Lead","terminal-reported","caller-reported")
    // —— §6.2.2 按 ID 定位，不按队首猜 ——
    // 多卡投影与 derive/run/dispatch-plan 同源（pendingDecisionsOf：migrate 冲突卡仅是列表一员，
    // 不再垄断选择；排序只用于展示）。多张有效待决卡时缺 ID 同步拒绝并列出全部 ID/用途；
    // 单张时普通历史卡保留无 ID 兼容，意图卡/刷新卡/包恢复卡仍必须携带实际被答复的 ID。
    const { open: openCards } = pendingDecisionsOf({ journal: task.journal })
    if (openCards.length === 0 && (decisionId === undefined || decisionId === null || decisionId === "")) {
      throw fail("DECISION_STALE", "当前没有等待中的决定", { issues: [{ rule: "decision-id" }] })
    }
    // 已决 ID 的幂等重放（§6.2.2-2：仅同 ID 同选项幂等重显自身结果；B9：不同选项、已作废卡
    // 与损坏 ID 一律返回 stale，不冒充成功也不消费其他卡）——优先于空待决列表检查。
    if (decisionId !== undefined && decisionId !== null && decisionId !== "") {
      // B9：同 ID 不同正文的损坏账本——不能靠顺序猜测，拒绝肯定性选择（安全取消走重签/人工修复）
      if (duplicateIssuedIds(task.journal).includes(decisionId)) {
        throw fail("DECISION_STALE", "卡片 " + decisionId + " 在 journal 中存在多条不同正文（账本损坏）：不能按顺序猜测答复。请人工核对 journal 的 decision-issued 事件，修复或重签后再 decide。", { issues: [{ rule: "decision-corrupt" }] })
      }
      const decidedEvents = task.journal.filter((e) => e.type === "decided" && e.detail?.decisionId === decisionId)
      const decidedEvent = decidedEvents.at(-1)
      if (decidedEvent && !openCards.some((c) => c.detail?.decisionId === decisionId)) {
        if (superseded(decidedEvent.detail)) {
          throw fail("DECISION_STALE", "卡片 " + decisionId + " 已被作废（superseded，非用户答复）：其批准或刷新语义不可复用。请查看当前待决卡（" + (openCards.map((c) => c.detail.decisionId).join("、") || "无") + "）或调 tw-dispatch / tw dispatch-plan 重签最新卡片。", { issues: [{ rule: "decision-stale" }] })
        }
        // 重放须匹配原选项：本次 choice 与已决 choice 不同 → stale（不把新选项冒充为已决成功）
        const issuedForId = task.journal.filter((e) => e.type === "decision-issued" && e.detail?.decisionId === decisionId).at(-1)?.detail
        if (issuedForId && confirmationProblem(issuedForId)) throw fail("DECISION_STALE", "原卡事实或选项不可核验，请核对历史记录。", { issues: [{ rule: "decision-corrupt" }] })
        const originalPick = refFormat(task.journal)?resolveIssuedChoice(issuedForId,decidedEvent.detail):(issuedForId?.choices ?? []).find(o=>o.label===decidedEvent.detail.choice)
        if (!originalPick || originalPick.n !== choice) {
          throw fail("DECISION_STALE", "卡片 " + decisionId + " 此前已按选项 " + originalPick.n + "（" + decidedEvent.detail.choice + "）决定；不同选项不能通过重放变更。当前有效待决卡：" + (openCards.map((c) => c.detail.decisionId).join("、") || "无") + "。", { issues: [{ rule: "decision-choice" }] })
        }
        if(decidedEvent.detail.submittedBy&&!sameValue(decidedEvent.detail.submittedBy,submitter))throw fail("DECISION_STALE","原决定由其他执行者提交；不得重复署名。")
        return { ok: true, task: name, decisionId, choice: originalPick.label, choiceN:originalPick.n,...(decidedEvent.detail.signedBy?{signedBy:decidedEvent.detail.signedBy}:{}), replay: true, next: "run", note: "该卡片此前已决定（幂等重放原结果）：不重复提交，也不消费其他待决卡。后续仍须核验磁盘与当前基线一致。" }
      }
    }
    if (openCards.length === 0) throw fail("DECISION_STALE", "当前没有等待中的决定", { issues: [{ rule: "decision-id" }] })
    const mustHaveId=needsExplicitDecisionId(openCards)
    let card = null
    if (decisionId !== undefined && decisionId !== null && decisionId !== "") {
      card = openCards.find((c) => c.detail?.decisionId === decisionId) ?? null
      if (!card) {
        throw fail("DECISION_STALE", `卡片 ${decisionId} 不存在或不属于本任务。当前有效待决卡：${openCards.map((c) => `${c.detail.decisionId}（${cardPurpose(c)}）`).join("、")}。请用实际向用户展示且被答复的卡片 ID 重新 decide。`, { issues: [{ rule: "decision-id" }] })
      }
    } else {
      if (mustHaveId) {
        throw fail("DECISION_STALE", `当前有 ${openCards.length} 张有效待决卡（${openCards.map((c) => `${c.detail.decisionId}（${cardPurpose(c)}）`).join("、")}），必须用 --decision-id 指定实际答复的卡片。`, { issues: [{ rule: "decision-id" }] })
      }
      card = openCards[0]
    }
    // 恢复账本原卡字段（openCards 元素 = {seq, detail, kind}；decide 校验一律按 journal 原 detail 同钉）
    const pending = card.detail
    assertUniqueCards(task)
    const projectionProblem = confirmationProblem(pending)
    if (projectionProblem) throw fail("DECISION_STALE", projectionProblem.message, { issues: [{ rule: "decision-corrupt" }] })
    const options = pending.choices ?? []
    const picked = options.find((o) => o.n === choice)
    if (!picked) throw fail("DECISION_STALE", `选项序号 ${choice} 不在卡片 ${pending.decisionId} 中。合法选项：${options.map((o) => `${o.n}=${o.label}`).join("、")}`, { issues: [{ rule: "decision-choice" }] })
    if(pending.kind==="human-gate"&&["accept-stage","rework-stage"].includes(picked.grant)&&openCards.some(c=>(c.detail.refresh?.replaces??c.detail.replaces)===pending.decisionId))throw fail("DECISION_PENDING","原验收卡已有指名替代候选；先按实际候选卡答复或取消，不先消费原门。")
    if(delegated&&(pending.kind!=="human-gate"||picked.grant!=="accept-stage"))throw fail("AUTH_ACTOR_INVALID","受托签发只允许本门实际通过选项，不授权返工、改合同或其他操作。")
    if (direction && (!direction.amend || picked.grant !== "rework-stage" || card.kind !== "human-gate" || !decisionId)) {
      throw fail("USAGE", "决定只允许在实际展示的人工门返工卡上附带 --user-direction.amend；其他选择和 --note 不授予意图修改。", { issues: [{ rule: "decide-amend" }] })
    }
    if(pending.kind==="route-choice"){
      const target=pending.routeSelection
      const events=[{type:"decided",detail:{decisionId:pending.decisionId,kind:pending.kind,choiceN:picked.n,grant:picked.grant,submittedBy:submitter}}]
      if(picked.grant==="record-route"){
        await assertBindingConflictFree(projectRoot,task,pending)
        const stage=currentStageOf(task.journal,task.scope),route=routeProjection({...task,stageId:stage,intent:authorizedEffectiveIntent(task)})
        if(target.stage!==stage||target.stageEntrySeq!==stageEntrySeqOf(task.journal)||route?.version!==target.requestVersion||route.state==='blocked'||Boolean(target.requestCreated)!==(route.state==='unspecified'))throw fail("DECISION_STALE","路线指定或所在阶段已变化，请重新准备。")
        const problem=routeChoiceProblem(target.route,route.request??target.requestCreated,target.choice,target.basis,policy)
        if(problem)throw fail("ROUTE_REQUIRED",problem)
        requireAuthorized(task,{kind:"recordRoute",actor:human(task),humanChoice:{kind:"humanChoice",choiceRef:pending.decisionId},target:stageResource(task,"route",[target.route])})
        events.push({type:"route-recorded",detail:{...target,requestVersion:target.requestCreated?task.journal.length+2:target.requestVersion,proof:{mode:"human-choice",decisionId:pending.decisionId}}})
        if(pending.replaces)events.push({type:"decided",detail:{decisionId:pending.replaces,disposition:"superseded",reason:"明确改判"}})
      }
      await appendEventsUnlocked(task,events);return {ok:true,task:name,decisionId:pending.decisionId,choice:picked.label,next:"run"}
    }
    // —— §6.2.1/§6.3 刷新卡与包恢复卡的确认分支（原子提交，不走通用 decide 路径）——
    if (card.kind === "artifact-refresh" || pending.kind === "artifact-refresh") return decideRefreshCard({ projectRoot, task, name, pending, picked, choice, note,submitter })
    if (card.kind === "package-edit") return commitPackageEdit({projectRoot,task,name,pending,picked,submitter})
    if (card.kind === "package-recovery" || pending.kind === "package-recovery") return decidePackageRecoveryCard({ projectRoot, task, name, pending, picked, choice, note,submitter })

    const technical=technicalCardState(task,pending)
    if((technical||pending.expertWait)&&picked.grant==="extra-round")throw fail("DECISION_STALE","待决专家结论须实际用户方向或定向补证，不可追加轮次替代。",{issues:[{rule:"decision-round-stale"}]})
    if(technical&&!decisionId)throw fail("DECISION_STALE","请用实际展示的技术卡 ID 答复。",{issues:[{rule:"decision-id"}]})
    const stageId = deriveTask(task).stage
    const staleExecution = staleExecutionCards(task).some((c) => c.detail.decisionId === pending.decisionId)
    if (staleExecution && picked.grant !== "stop-task") throw fail("DECISION_STALE", "现行实质合同已变化，原卡绑定的评审或返工依据已失效；重新推进后按新卡答复。", { issues: [{ rule: "decision-contract-stale" }] })
    if (maybeRoundLimit(pending)) {
      const checked = inspectRoundLimit(task, pending)
      if (pending.kind === "round-limit" || checked.binding) {
        if (!decisionId) throw fail("DECISION_STALE", "轮次上限须使用实际展示卡的 --decision-id。", { issues: [{ rule: "decision-id" }] })
        const extra = picked.grant === "extra-round"
        if (extra && !checked.binding) throw fail(checked.prerequisite ? "USAGE" : "DECISION_STALE", checked.prerequisite ? "先处理其他待决前置卡，不能越过它们追加额度。" : "返工依据或包实例已变化：该卡不能追加额度，可安全结束或重新推进签卡。")
        const source = { kind: "humanChoice", choiceRef: decisionId, selection:choiceSelection(pending,picked),submittedBy:submitter }
        const target = stageResource(task, extra ? "budget" : "task", [extra ? "round-limit" : "partial-stop", decisionId])
        const auth = requireAuthorized(task, { kind: extra ? "addRounds" : "stopTask", actor: human(task), humanChoice: source, target })
        const events = [{ type: "decided", detail: { decisionId, kind: "round-limit", choiceN:picked.n, grant:picked.grant,...(extra ? {roundLimit:checked.binding}: {}), proof: { mode: "caller-reported" }, source, authorizedEffects: auth.requested, submittedBy: submitter, ...(note ? { note } : {}) } }]
        if (!extra) events.push({ type: "task-completed", detail: { stage: stageId, by: "user", form: "partial" } })
        await appendEventsUnlocked(task, events)
        return { ok: true, task: name, decisionId, choice: picked.label, next: "run" }
      }
      if (picked.grant === "extra-round" && (checked.prerequisite || deriveTask({ ...task, journal: task.journal.filter((event) => event.detail?.decisionId !== pending.decisionId) }).wave?.kind !== "converge-user")) throw fail("DECISION_STALE", "历史额度卡缺少可核验的绑定，请按当前事实重签。", { issues: [{ rule: "decision-round-stale" }] })
    }
    const current = task.artifacts.items.filter((item) => item.stage === stageId)
    // F5/F6 指纹（决定落盘与 gate 判定共用同一导出纯函数；R4 同源）
    const reviewState = currentReviewFpOf(task, { stage: stageId }, workflow, policy)
    const pkgArr = Array.isArray(task.packages) && task.packages.length ? task.packages : null
    const artifactFp = artifactFingerprints(current, pkgArr)
    // F6-3 + R3-7：未决人工门卡做「签发指纹 vs 当前指纹」与「签发序 vs 基线提交序」双重对比——
    // 同字节刷新（指纹不变）形成新基线身份后，旧卡签发早于新基线，迟到 accept 一律拒绝（须重签）。
    if (pending.gateId && pending.gateId !== INTAKE_GATE && !humanDecisionFresh({ decided: pending.fingerprints, artifactFp, ...reviewState })) {
      throw fail("DECISION_STALE", "该卡片的签发指纹已失效（等待期评审链或制品发生变化）：tw status 查看事实，调 tw-dispatch / tw dispatch-plan 重签最新卡片后重新 decide", { issues: [{ rule: "decision-human-stale" }] })
    }
    if (pending.gateId && pending.gateId !== INTAKE_GATE) {
      const floor = baselineCommitFloor({ journal: task.journal, reports: task.reports.filter((r) => r.stage === stageId) })
      const issuedSeq = Math.max(-1, ...task.journal.filter((e) => e.type === "decision-issued" && e.detail?.decisionId === pending.decisionId).map((e) => e.seq ?? -1))
      if (issuedSeq < floor) {
        throw fail("DECISION_STALE", "该卡片签发后基线报告身份已更新（刷新或迟到重交形成新基线）：旧卡不可批准。调 tw-dispatch / tw dispatch-plan 重签最新卡片后重新 decide。", { issues: [{ rule: "decision-human-stale" }] })
      }
    }
    // §6.2/§6.2.2-3：人工门 accept 前实时核验磁盘原始字节与各包有效清单摘要——脏盘批准同步拒绝
    // （不写决定、不作废卡片；用户将文件按授权恢复到报告摘要后可用同一张卡自己的 ID 再批准）。
    if (pending.gateId && pending.gateId !== INTAKE_GATE && (picked.grant === "accept-stage" || newSemantics(task.intent) && picked.grant === "rework-stage")) {
      // 与刷新、包恢复及展示层同口径：未决迁移/意图卡必须先处理，安全结束不受此守卫影响。
      const blocking = openCards.filter((c) => c.detail?.decisionId !== pending.decisionId && (c.detail?.migrate || c.detail?.gateId === INTAKE_GATE))
      if (blocking.length) {
        throw fail("USAGE", "存在未决前置卡（" + blocking.map((c) => c.detail.decisionId + (c.detail.migrate ? "（迁移冲突）" : "（意图确认）")).join("、") + "）：人工门批准不得绕过先决条件。先处理前置卡后再批准，或安全结束任务。", { issues: [{ rule: "decision-prerequisite" }] })
      }
      if (newSemantics(task.intent)) {
        const info = await intakeState(task)
        if (!executionContractOf(task).contractReady || currentConfirmedIntake(task)?.fingerprint !== info.fingerprint) throw fail("INTAKE_UNCONFIRMED", "当前完整合同尚未授权；先确认实际意图和计划，再按现行评审批准。")
      }
      const verification = await verifyStageArtifacts(projectRoot, task, stageId)
      if (!verification.ok) {
        throw fail("USAGE", "磁盘内容与登记摘要不一致，人工门批准被拒绝（不写决定；本卡保留待决）：\n- " + verification.mismatches.map((m) => (m.path ?? "?") + "：" + m.reason + "（期望 " + (m.expected ?? "?") + (m.actual ? "，实际 " + m.actual : "") + "）").join("\n- ") + "\n恢复：tw restore --task " + name + " --path <路径> 从有效快照恢复原始字节，或 Lead 在用户明确确认后用 tw refresh-artifacts 刷新待审基线。", { issues: [{ rule: "decision-artifacts" }] })
      }
    }
    // 升档审批机制已删除：历史未决升档卡保持审计事实，但不再可答（收口由 dispatch 通道完成）。
    if (isLegacyEscalationCard(pending)) {
      throw fail("DECISION_STALE", "该卡属于已删除的升档审批机制：调 tw-dispatch（或 tw dispatch-plan）推进一次即自动收口（decided:superseded）并重推导，随后按意图确认卡/模型配置重新推进", { issues: [{ rule: "decision-escalation-legacy" }] })
    }
    // 意图确认卡：指纹必须与当前稳定投影一致（等待期改意图/roles/packages → 旧卡拒绝直答）；
    // unresolved 时不允许"确认开始"（确认语义是模型符合预期，不能假确认）。
    let intakeRoles = null
    let confirmedSnapshot = null
    if (pending.gateId === INTAKE_GATE) {
      if (pending.recoveryAuthorization && picked.grant === "revise-intake") {
        await appendEventsUnlocked(task, [{ type: "decided", detail: { decisionId: pending.decisionId, choiceN:picked.n, grant: "revise-intake" } }])
        return { ok: true, task: name, decisionId: pending.decisionId, next: "run", note: "候选计划意图卡已取消，未确认恢复计划；可重新准备。" }
      }
      const stateInfo = await intakeState(task)
      let confirmationSnapshot = stateInfo.snapshot
      if (pending.recoveryAuthorization) {
        confirmationSnapshot = candidateSnapshotOf(task, pending, stateInfo, openCards)
        if (!confirmationSnapshot) throw fail("DECISION_STALE", "候选恢复计划、受阻报告或当前授权已变化：该候选意图卡不可确认，请重新准备恢复卡。", { issues: [{ rule: "recovery-candidate" }] })
      }
      if (pending.intakeFingerprint !== digestValue(confirmationSnapshot)) {
        throw fail("DECISION_STALE", "意图、角色模型或包模型在签发后已变化：tw status 查看事实，调 tw-dispatch / tw dispatch-plan 重签确认卡后重新 decide", { issues: [{ rule: "decision-intake-stale" }] })
      }
      intakeRoles = stateInfo.roles
      if (picked.grant === "accept-intake") {
        confirmedSnapshot = pending.intakeSnapshot ?? confirmationSnapshot
        const {missingRoles:unresolved}=inspectRoleReadiness(task,{roles:intakeRoles})
        if (unresolved.length) throw fail("INTAKE_ROLES_UNRESOLVED", "角色模型仍未解析（" + unresolved.join("、") + "）：补齐 DSH 当前 profile 的 team-work-dsh.tiers（tw models 查看）后 tw roles --resolve 重签确认卡；unresolved 时不能确认开始")
        // 旧版已签卡也须重新验证当前平台可写范围，不能仅凭 SHA 为历史错误放行。
        const confirmationTask = pending.recoveryAuthorization ? { ...task, packages: pendingDecisionsOf({ journal: task.journal }).open.find((c) => c.detail.decisionId === pending.recoveryAuthorization.decisionId).detail.recovery.plan } : task
        assertCompleteIntake(confirmationTask, stateInfo.roles)
        await guardExecutionChange(task, latestConfirmedIntake(task)?.snapshot ?? stateInfo.snapshot, confirmedSnapshot, { committing: !pending.recoveryAuthorization })
        if(!sameValue(pending.grantItems,expandAccess(confirmationTask,confirmedSnapshot)))throw fail("DECISION_STALE","实际权限资源生命期已变化，须重新签卡。")
      }
      if (picked.grant === "revise-intake") {
        return { ok: true, task: name, decisionId: pending.decisionId, next: "run", note: "未落盘决定：用 tw intent / tw roles / tw plan 修改后，调 tw-dispatch 会作废旧卡并重签；确认卡未确认前不派发" }
      }
    }
    // 已有会话换模型卡：三个选项分别写 keep-session 绑定 / session-reset 事实 / 回滚 roles。
    const fresh = pending.requiresFreshSession ?? null
    if (fresh && !["keep-session", "retire-and-recreate", "rollback-model"].includes(picked.grant)) {
      throw fail("DECISION_STALE", "换模型确认卡只接受 保留原会话 / 重开会话 / 回滚 roles 三个选项", { issues: [{ rule: "decision-choice" }] })
    }
    // E2：卡面必须与当前配置同钉——签发后 roles/packages 变化（含绕过 roles 命令的外部改动）拒绝直答。
    if (fresh && pending.freshSessionFingerprint !== undefined) {
      const current = await currentFreshFingerprint(task, fresh)
      if (!current.fingerprint || current.fingerprint !== pending.freshSessionFingerprint) {
        throw fail("DECISION_STALE", "该换模型卡签发后角色/包模型已变化（当前卡片与配置不再一致）：tw status 查看事实，调 tw-dispatch / tw dispatch-plan 重签后再决定", { issues: [{ rule: "decision-model-stale" }] })
      }
    }
    const decision = {
      decisionId: pending.decisionId,
      gateId: pending.gateId ?? null,
      ...(pending.kind ? { kind: pending.kind } : {}),
      ...(pending.gateId && pending.gateId !== INTAKE_GATE ? { stage: stageId, stageEntrySeq: stageEntrySeqOf(task.journal) } : {}),
      ...(pending.causeDecisionId ? { causeDecisionId: pending.causeDecisionId } : {}),
      choiceN:picked.n,
      ...(picked.grant ? { grant: picked.grant } : {}),
      ...(picked.batchKey ? { batchKey: picked.batchKey } : {}),
      ...(pending.gateId === INTAKE_GATE ? { intakeFingerprint: pending.intakeFingerprint, modelRefs: intakeRoles, ...(protectedIntake(pending.intakeVersion) ? { intakeVersion: pending.intakeVersion } : {}) } : {}),
      ...(confirmedSnapshot ? { intakeSnapshot: confirmedSnapshot } : {}),
      ...(fresh && picked.grant === "keep-session" ? { sessionId: fresh.sessionId, role: fresh.role, keptModelRef: fresh.fromModelRef, rolesDigest: fresh.rolesDigest } : {}),
      ...(fresh && picked.grant === "retire-and-recreate" ? { sessionId: fresh.sessionId, role: fresh.role } : {}),
      ...(fresh && picked.grant === "rollback-model" ? { sessionId: fresh.sessionId, role: fresh.role, target: fresh.target ?? "roles", restoredModelRef: fresh.fromModelRef } : {}),
      // F5/F6：决定绑定双指纹——artifactFingerprint（每包「包→指纹」映射）+ reviewFingerprint；
      // fingerprint 旧字段双写（§7 回滚兼容：旧版 runtime 读旧字段仍可判定）
      ...(pending.gateId && pending.gateId !== INTAKE_GATE ? { fingerprint: artifactsFingerprint(current), artifactFingerprint: artifactFp, reviewFingerprint: reviewState.reviewFp, expertRequired: reviewState.expertRequired, ...(reviewState.executionFloor !== undefined ? { executionFloor: reviewState.executionFloor } : {}) } : {}),
      ...(picked.grant === "rework-unfixed" && Array.isArray(pending.reworkStalemate) ? { packages: pending.reworkStalemate } : {}),
      ...(note ? { note } : {}),
      submittedBy:submitter,
      proof: { mode: "caller-reported", at: new Date().toISOString() },
      at: new Date().toISOString(),
    }
    const file = path.join(task.root, "decisions.json")
    const existing = {items:[...task.decisions,decision]}
    const events = [{ type: "decided", detail: decision }]
    if (fresh || picked.grant === "stop-task" || picked.grant === "rework-stage" || ["rework-rerun", "rework-unfixed", "accept-as-is"].includes(picked.grant)) {
      const operation = fresh ? "disposeSession" : picked.grant === "stop-task" ? "stopTask" : "rework"
      const source = { kind: "humanChoice", choiceRef: pending.decisionId, selection:choiceSelection(pending,picked),submittedBy:submitter }
      const target = fresh ? stageResource(task, "session", [fresh.role, fresh.package ?? "(solo)", fresh.sessionId], fresh.role === "owner" ? fresh.package ?? null : undefined) : stageResource(task, operation === "stopTask" ? "task" : "gate", [pending.gateId ?? pending.decisionId])
      const auth = requireAuthorized(task, { kind: operation, actor: human(task), humanChoice: source, target })
      decision.source = source; decision.authorizedEffects = auth.requested
    }
    if(pending.kind==="human-gate"&&picked.grant==="accept-stage"){
      const execution=executionContractOf(task),artifactVerification=await verifyStageArtifacts(projectRoot,task,stageId)
      const evaluation=gateCheck({...task,stageId,intent:authorizedEffectiveIntent(task),artifactVerification,executionFloor:execution.executionFloor,contractReady:execution.contractReady,allReports:task.reports})
      if(!evaluation.preHumanReady||!evaluation.sealClaims||!sameValue(evaluation.sealClaims,pending.sealClaims))throw fail("DECISION_STALE","当前签前技术条件或材料依据与实际呈现卡不一致；补证、复评后重签。")
      if(delegated&&!eligibleSigners(task,pending.gateId,evaluation.sealClaims).some(a=>a.role===actual.role&&a.bindingRef===actual.bindingRef))throw fail("SEAL_SIGNER_UNRESOLVED","本卡没有仍有效且独立、绑定当前执行者的签发委派；保留 Human 本人确认。")
      const signer=delegated?actual:human(task),source={kind:delegated?"delegatedChoice":"humanChoice",choiceRef:pending.decisionId,selection:choiceSelection(pending,picked),submittedBy:submitter,proofRef:pending.decisionId}
      const auth=requireAuthorized(task,{kind:"signSeal",actor:signer,target:stageResource(task,"gate",[pending.gateId]),actualChoice:choiceSelection(pending,picked),preHumanReady:true,authors:evaluation.sealClaims.material.flatMap(m=>m.authorRefs),scope:signingScope(evaluation.sealClaims),...(delegated?{}:{humanChoice:source})})
      if(delegated){source.humanGrantRef=auth.keyUses[0].batchId;source.signingKeyRef=auth.keyUses[0].keyId}
      const old=task.journal.findLast(e=>e.type==="seal-issued"&&e.detail.subject?.stageEntry===stageEntrySeqOf(task.journal)&&e.detail.subject?.gateOrRequest===pending.gateId)?.detail
      const seal=confirmationSeal({...task,journal:[...task.journal,{seq:task.journal.length+1}]},{...evaluation.sealClaims,sealId:"seal-"+randomBytes(12).toString("hex"),actualChoice:choiceSelection(pending,picked),signedBy:signer,source,...(old?{supersedes:old.sealId}:{})})
      decision.signedBy=signer;decision.sealId=seal.sealId
      events.push({type:"seal-issued",detail:seal},...keyUseEvents(auth,seal.sealId))
    }
    let restorePackage = null
    let restoreRole = null
    if (picked.grant === "stop-task") events.push({ type: "task-completed", detail: { stage: stageId, by: "user", form: "partial" } })
    if (fresh && picked.grant === "retire-and-recreate") {
      events.push({ type: "session-reset", detail: { role: fresh.role, package: fresh.package ?? null, scene: fresh.scene ?? stageId, reason: "用户选择作废当前波、重开会话（全新上下文）", decisionId: pending.decisionId, fromModelRef: fresh.fromModelRef, toModelRef: fresh.toModelRef } })
    }
    if (fresh && picked.grant === "rollback-model") {
      const authorized = modelRollbackChange(pending)
      if (!authorized) throw fail("DECISION_STALE", "无法核对原卡的回滚目标或旧模型，请重新推进签卡。", { issues: [{ rule: "decision-model-stale" }] })
      const { roles, snapshot: before } = await intakeState(task)
      if (fresh.target === "package") {
        // 同批登记完整包计划；不改其他包或角色模型。
        restorePackage = (task.packages ?? []).map((pkg) => pkg.id === fresh.package ? { ...pkg, model: authorized.value } : pkg)
        // 原换模型卡只承诺一个包的完整新值，不将签发时的整表当成权威。
        const delta = packageChanges(task, restorePackage)
        events.push({ type: "package-resources-committed", detail: { delta, source: decision.source, decisionId: pending.decisionId, proposedOnly:true } })
      } else {
        restoreRole = fresh
        roles[fresh.role] = authorized.value
        events.push({ type: "role-models-changed", detail: { changes: [{ role: fresh.role, from: fresh.toModelRef, to: authorized.value, reason: "用户选择回滚 roles 到首派模型", decisionId: pending.decisionId }] } })
      }
      const after = intakeSnapshot({ task, roles, packages: restorePackage ?? task.packages })
      const changes = intakeFieldChanges(before, after)
      if (changes.length !== 1 || changes[0].field !== authorized.field || !sameValue(changes[0].to, authorized.value)) {
        throw fail("DECISION_STALE", "原卡只授权回滚其所列模型，实际回滚值已变化，请重新推进签卡。", { issues: [{ rule: "decision-model-stale" }] })
      }
      // 不代答独立的意图差异；完整快照有缺口时，保留本项来源等候后续确认。
      Object.assign(events[0].detail, { grant: picked.grant, proof: decision.proof })
      events.push({ type: "intent-prepared", detail: { beforeFingerprint: digestValue(before), fingerprint: digestValue(after), changes,
        rollbackDecisionId: pending.decisionId, covered: [authorized], proof: decision.proof } })
      const eligibility = directIntentEligibility(task, after, events)
      if (eligibility.eligible) {
        for (const { detail } of openCards.filter((c) => c.kind === "intent" && !c.detail.recoveryAuthorization)) events.push({ type: "decided", detail: { decisionId: detail.decisionId, disposition:"superseded", reason: "实际配置已回滚，完整差异已有明确授权。" } })
        events.push(intentAuthorizationEvent(after, eligibility))
      }
    }
    // F9 四类恢复：异 digest 多报告 → 用户选择保留一版，其余波写 dispatch-superseded（未经评审的内容不得混入收敛基线）
    const migrate = pending.migrate
    if (migrate && Array.isArray(migrate.candidates)) {
      const pickedIdx = options.findIndex((o) => o.n === choice)
      const kept = migrate.candidates[pickedIdx]
      for (const cand of migrate.candidates) {
        if (!kept || cand.key === kept.key) continue
        events.push({ type: "dispatch-superseded", detail: { waveId: cand.waveId, reason: `迁移恢复：用户选择保留 ${kept.key} 的版本` } })
      }
    }
    let amended = null
    if (direction?.amend) {
      const before = (await intakeState(task)).snapshot
      const update = await intentAmendment(task, before, parseIntentAmendment(direction.amend, task.intent), direction,task.journal.length+events.length+1)
      if (update.event) {
        amended = update.intent
        const eligibility = directIntentEligibility(task, update.after, [...events, update.event])
        events.push(update.event)
        if (eligibility.eligible) {
          for (const { detail } of openCards.filter((c) => c.kind === "intent" && !c.detail.recoveryAuthorization)) events.push({ type: "decided", detail: { decisionId: detail.decisionId, disposition:"superseded", reason: "人工门答复中的明确要求已覆盖本意图。" } })
          events.push(intentAuthorizationEvent(update.after, eligibility))
        }
      }
    }
    let registryAfter=null
    if(restoreRole){const registry=await readRegistry(task);if(registry.corrupt)throw fail("AGENTS_STATE_CORRUPT",registry.corrupt);registryAfter={...registry.agents,roles:{...normalizeRoleEntries(registry.roles).roles,[restoreRole.role]:normalizeModelRef(restoreRole.fromModelRef,"requiresFreshSession.fromModelRef")}};events.push({type:"registry-committed",detail:{registry:registryAfter}})}
    await appendEventsUnlocked(task,events)
    await atomicJson(file,existing)
    if(registryAfter)await atomicJson(path.join(task.root,"agents.json"),registryAfter)
    // 决定与完整回滚计划先在 journal 同批提交；packages.json 只是可重建视图。
    if (restorePackage) await atomicJson(path.join(task.root, "packages.json"), { items: restorePackage })
    if (amended) await atomicJson(path.join(task.root, "intent.json"), amended)
    return { ok: true, task: name, decisionId: decision.decisionId, choice: picked.label,choiceN:picked.n,...(decision.signedBy?{signedBy:decision.signedBy,sealId:decision.sealId}:{}), next: "run" }
  })
}

// I8 + §6.2 恢复按有效报告选版本（用户拍板：retire 整包回退、restore 默认有效版本 + 历史恢复）：
//   默认从该路径所属的最新未作废有效报告查快照，先验证快照自身字节摘要再恢复原始字节；
//   --list 只读列出可验证的非作废报告版本；--source <reportId@ver> 恢复用户明确选择的历史版本。
//   恢复历史只写文件、不改变当前有效清单；字节不同于当前基线时后续门禁仍不通过（回执明确提示）。
//   快照兼容 bytes-v1（base64 原始字节）与旧 content（UTF-8 文本）两种格式。
async function readSnapshotBytes(taskRootDir, snapshotRef, expectedDigest, expectedAlgorithm) {
  // 新协议不允许旧文本快照作为恢复、刷新或归档的有效字节来源。
  if(expectedAlgorithm!==BYTES_DIGEST_ALGORITHM||!/^[0-9a-f]{64}$/.test(expectedDigest??"")||snapshotRef!=="snapshots/"+expectedDigest+".json")throw fail("STATE_CORRUPT","快照引用或摘要算法不符合 keyseal/1；保留原件，不猜测旧格式。")
  const raw=await readStableArtifactBytes(taskRootDir,snapshotRef)
  let snap
  try{snap=JSON.parse(raw.toString("utf8"))}catch{throw fail("STATE_CORRUPT","快照 "+snapshotRef+" 不是有效 JSON，请核对可信快照或重新交付。")}
  if(!snap||snap.format!=="bytes-v1"||snap.digest!==expectedDigest||snap.digestAlgorithm!==expectedAlgorithm||typeof snap.data!=="string")throw fail("STATE_CORRUPT","快照身份、算法或原始字节结构不符合登记事实。")
  const bytes=Buffer.from(snap.data,"base64")
  if(bytes.toString("base64")!==snap.data||digestBytes(bytes)!==expectedDigest)throw fail("STATE_CORRUPT","快照原始字节与登记摘要不一致。")
  return bytes
}


// B6/§6.2 恢复按当前有效基线选版本：默认从该路径所属包**当前有效清单**查快照恢复原始字节；
// --list 只读列出可验证的非作废历史版本（journal 事件流保留每 ver 事实，含被视图覆盖的同 key 旧版）；
// --source 恢复用户明确选择的历史版本。写回沿用防逃逸/防符号链接保护（交付后路径被替换为
// 目录符号链接时拒绝越出项目）。历史恢复只写文件、不改当前有效清单；字节异于基线时后续门禁不通过。
async function cmdRestore({ projectRoot, name, target, source = null, list = false,confirm=false,token }) {
  target=normalizeProjectPath(target)
  if (target===null) throw fail("USAGE", "restore 需要合法 --path <项目内相对路径>（可恢复路径见 tw gate / 任务登记清单）", { issues: [{ flag: "--path", rule: "restore-path" }] })
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const initial = await loadTask(projectRoot, name, { workflow, policy })
  if (!confirm) return resolveRestore({ projectRoot, task: initial, name, target, source, list,confirm,token })
  return withTaskWrite(initial, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy })
    return resolveRestore({ projectRoot, task, name, target, source, list,confirm,token })
  })
}

async function resolveRestore({ projectRoot, task, name, target, source, list,confirm,token }) {
  // 只从新协议权威发布报告选择历史/当前版本，纯复验、旧视图不提供快照来源。
  // B6：候选版本从 journal 事件流取（每 (reportId, ver) 一条，非作废 delivered），视图文件只作补充。
  const excluded = supersededKeys(task.journal)
  const candidates = []
  const seenVer = new Set()
  const eventCandidates = []
  for (const e of task.journal) {
    if (e.type !== "report-committed" || !e.detail?.reportId) continue
    const d = e.detail
    if (d.kind !== "deliver" || d.role !== "owner" || d.effect !== "publishMaterial" || d.payload?.outcome !== "delivered") continue
    if (d.dispatchKey != null && excluded.has(d.dispatchKey)) continue
    const paths = d.payload.paths
    if (!paths || !paths.includes(target)) continue
    const fileEntry = (Array.isArray(d.files) ? d.files : []).find((f) => f.path === target)
    eventCandidates.push({
      seq: e.seq ?? 0, reportId: d.reportId, ver: d.ver ?? 1, dispatchKey: d.dispatchKey ?? null,
      stage: d.stage, package: d.package ?? null, kind: fileEntry?.kind ?? d.kinds?.[target],
      evidence: reportEvidence(task, { ...d, commitSeq: e.seq, files: (d.files??[]).map(f=>({...f,kind:f.kind??d.kinds?.[f.path]})) }),
      digest: fileEntry?.digest ?? null, algorithm: fileEntry?.digestAlgorithm ?? null,
      snapshotRef: fileEntry?.snapshotRef ?? (fileEntry?.digest ? "snapshots/" + fileEntry.digest + ".json" : null),
      at: e.at ?? null,
    })
  }
  for (const cand of [...eventCandidates].sort((a, b) => a.seq - b.seq).reverse()) {
    const key = cand.reportId + "@" + cand.ver
    if (seenVer.has(key)) continue
    if (cand.digest && cand.snapshotRef) { seenVer.add(key); candidates.push(cand) }
  }
  // 元数据缺失且旧报告/索引也无法补足的事件才列为坏候选。
  for (const cand of eventCandidates) {
    const key = cand.reportId + "@" + cand.ver
    if (!seenVer.has(key)) { seenVer.add(key); candidates.push(cand) }
  }
  // 下层材料仍是当前依赖时也可恢复同版，不必为了恢复字节制造一次新发布。
  const currentReport = [...deliverBaselines({ journal: task.journal, reports: task.reports, groupedByStage: true }).values()]
    .map(b => b.report).filter(r => r.files?.some(f => f.path === target)).sort(reportOrderComparator(task.journal)).at(-1)
  const currentBaselineOwner = currentReport ? { package: currentReport.package ?? null, reportId: currentReport.reportId, ver: currentReport.ver ?? 1 } : null
  // 可选版本必须经过快照字节校验；缺失的当前引用不能作为历史版本的回退依据。
  const isCurrent = (c) => Boolean(currentBaselineOwner && c.reportId === currentBaselineOwner.reportId && c.ver === currentBaselineOwner.ver)
  const verify = async (c) => {
    if (!c.digest || !c.snapshotRef) throw fail("STATE_CORRUPT", "报告缺少可核验的快照引用或摘要。")
    return readSnapshotBytes(task.root, c.snapshotRef, c.digest, c.algorithm)
  }
  if (list) {
    const targetState=await restoreTargetState(projectRoot,target).catch(error=>({status:"unknown",reason:error.message}))
    const versions = [], brokenVersions = []
    for (const c of candidates) {
      const identity = { source: c.reportId + "@" + c.ver, current: isCurrent(c) }
      try {
        await verify(c)
        versions.push({ ...identity, inCurrentManifest: Boolean(currentBaselineOwner && c.reportId === currentBaselineOwner.reportId), dispatchKey: c.dispatchKey, stage: c.stage, digestAlgorithm: c.algorithm ?? "legacy-text", digest: c.digest, at: c.at, authority:targetState.status==="unknown"?{status:"unknown",reason:targetState.reason}:describeAuthority(task,restoreOperation(task,target,c,!isCurrent(c),targetState.digest)) })
      } catch (error) {
        brokenVersions.push({ ...identity, code: error.code ?? "STATE_CORRUPT", reason: error.message, fix: "核对可信快照或合法重交/授权刷新；不可选择此坏版。" })
      }
    }
    if (currentBaselineOwner && !candidates.some(isCurrent)) brokenVersions.push({ source: currentBaselineOwner.reportId + "@" + currentBaselineOwner.ver, current: true, code: "RESTORE_BASELINE_UNAVAILABLE", reason: "当前基线没有对应快照候选", fix: "核对可信快照、合法重交或授权刷新。" })
    return { ok: true, task: name, path: target, ...(currentBaselineOwner ? {} : { notInCurrentManifest: true }), complete: brokenVersions.length === 0, versions, brokenVersions }
  }
  return restoreExecute({ projectRoot, task, name, target, source, candidates, currentBaselineOwner, verify,confirm,token })
}

function restoreOperation(task,target,selected,historical,fromDigest){
  return {kind:'restore',actor:lead(task),target:restoreTarget(task,target,selected.kind),scope:{path:target,mode:historical?'history':'current',source:selected.reportId+'@'+selected.ver,digest:selected.digest,toDigest:selected.digest,fromDigest,baselineVersion:{reportId:selected.reportId,ver:selected.ver}}}
}
async function restoreExecute({ projectRoot, task, name, target, source, candidates, currentBaselineOwner, verify,confirm,token }) {
  const safeWrite=async(bytes,selected)=>{
    const claim={path:target,source:selected.reportId+'@'+selected.ver,digest:selected.digest,requestedSource:source??null},historical=currentBaselineOwner?.reportId!==selected.reportId||currentBaselineOwner?.ver!==selected.ver
    const targetState=await restoreTargetState(projectRoot,target),operation=restoreOperation(task,target,selected,historical,targetState.digest),registry=await readRegistry(task),range=[{path:target,artifactKind:selected.kind}]
    const writers=inflightBatch(task)?.open.filter(d=>d.role==='owner')??[],safety=writerSafetyOf(task,registry,range),inflight=writers.filter(d=>!Array.isArray(d.writable)||d.writable.some(w=>writablePathsOverlap(w.path,target)))
    let writerBlocked=Boolean(registry.corrupt||safety.required||inflight.length)
    try{await assertDistinctResources(projectRoot,[{owner:'restore-target',path:target},...(task.artifacts?.items??[]).filter(i=>i.path!==target).map(i=>({owner:'material:'+i.path,path:i.path})),...writers.flatMap(d=>(d.writable??[]).map(w=>({owner:d.key,path:w.path})))])}catch(error){if(error.code==='AUTH_PATH_ALIAS')writerBlocked=true;else throw error}
    const conflict=await conflictOf(projectRoot,{reads:[],writes:[operation.target]},pendingDecisionsOf(task).open),paused=await restorePause(task),authority=describeAuthority(task,operation),baselineMismatch=Boolean(task.artifacts.items.find(i=>i.path===target&&i.digest!==selected.digest)),status=targetState.status==='missing'?'missing':targetState.digest===selected.digest?'same':'different'
    const impact={path:target,claim,selected:{reportId:selected.reportId,ver:selected.ver,kind:selected.kind,digest:selected.digest},disk:diskFacts(targetState),baselineMismatch,resultMode:targetState.resultMode}
    const guards={writerBlocked,safety,inflight:inflight.map(d=>d.key),conflict,authority,paused},lease=previewLease(task,'restore',target,impact,guards),expectedToken=previewToken(lease)
    if(!confirm)return {ok:status==='same',task:name,code:status==='same'?'RESTORE_UNCHANGED':'RESTORE_CONFIRM_REQUIRED',path:target,source:claim.source,stage:selected.stage,package:selected.package,digest:selected.digest,size:bytes.length,current:!historical,baselineMismatch,target:{...diskFacts(targetState),status},previewToken:expectedToken,authority,writerSafety:{required:writerBlocked,conflicts:safety.conflicts,inflightKeys:guards.inflight},blockers:[...(writerBlocked?[{code:'WRITER_SAFETY_UNKNOWN',requirement:'核实重叠旧写者停写'}]:[]),...(conflict?[{code:'DECISION_PENDING',decisionId:conflict}]:[]),...(authority.missing.length?[{code:'AUTH_KEY_REQUIRED',missingKeys:authority.missing}]:[]),...(paused?[paused]:[])],message:status==='same'?'现盘已是所选原字节，无恢复需要。':'预览实际字节、普通权限及覆盖影响；未写入、未耗权。'}
    const prior=task.journal.findLast(e=>e.type==='artifact-restored'&&e.detail.previewToken===token)
    if(prior&&sameValue(prior.detail.claim,claim)&&sameValue(prior.detail.actor,operationActor())&&status==='same'&&targetState.mode===prior.detail.mode)return {idempotent:true,operationId:prior.detail.operationId,mode:targetState.mode}
    confirmPreview(lease,token)
    if(status==='same')return {unchanged:true,mode:targetState.mode}
    if(writerBlocked)throw fail('WRITER_SAFETY_UNKNOWN','恢复目标仍可能由在途或已作废旧写者修改；须核实停写。')
    if(conflict)throw fail('DECISION_PENDING','恢复与待决资源卡 '+conflict+' 的候选写入冲突。')
    const authorization=requireAuthorized(task,operation),operationId=newOperationId(),operationRef='restore:'+operationId
    return replaceRestoredFile({task,projectRoot,target,before:targetState,bytes,operationId,token,commit:()=>commitRecipe(task,[{type:'artifact-restored',detail:{path:target,claim,sourceRef:selected.evidence,source:{kind:'permission',keyUses:authorization.keyUses},authorizedEffects:authorization.requested,operationRef,operationId,previewToken:token,actor:operationActor(),mode:targetState.resultMode}},...keyUseEvents(authorization,operationRef)],{operationId})})
  }
  if (source != null) {
    const match = candidates.find((c) => c.reportId + "@" + c.ver === source)
    let bytes
    try {
      if (!match) throw fail("RESTORE_SOURCE_INVALID", "所选源不存在")
      bytes = await verify(match)
    } catch (error) {
      const available = []
      for (const candidate of candidates) {
        try { await verify(candidate); available.push(candidate.reportId + "@" + candidate.ver) } catch { /* 不把坏版列作可选 */ }
      }
      throw fail("RESTORE_SOURCE_INVALID", "所选源不可恢复：" + error.message + "；可选版本：" + (available.join("、") || "无"), { issues: [{ flag: "--source", rule: "restore-source" }] })
    }
    const effect=await safeWrite(bytes, match)
    if(!confirm)return effect
    const current = task.artifacts.items.find((i) => i.path === target)
    const matchesCurrent = current ? (current.digestAlgorithm === "sha256-bytes-v1" ? current.digest === digestBytes(bytes) : current.digest === match.digest) : null
    return { ok: true, task: name, restored: target, source: match.reportId + "@" + match.ver, digest: match.digest,...effect, ...(matchesCurrent === false ? { baselineMismatch: true } : {}), note: matchesCurrent === false ? "已按所选历史版本恢复文件内容（历史内容，当前有效基线未变）：如需成为当前基线，请成员按完整清单重新交付或由 Lead 在用户确认后刷新待审基线" : "已按所选版本恢复" }
  }
  // 默认恢复：当前有效基线所属版本（B6：不再取历史报告列表队首）
  const latest = currentBaselineOwner && candidates.find((c) => c.reportId === currentBaselineOwner.reportId && c.ver === currentBaselineOwner.ver)
  let bytes
  try {
    if (!latest) throw fail("RESTORE_BASELINE_UNAVAILABLE", "路径不在当前有效清单中或缺少当前版本快照候选")
    bytes = await verify(latest)
  } catch (error) {
    throw fail("RESTORE_BASELINE_UNAVAILABLE", "当前登记版本不可恢复：" + error.message, { issues: [{ flag: "--path", rule: "restore-baseline" }] })
  }
  const effect=await safeWrite(bytes, latest)
  if(!confirm)return effect
  return { ok: true, task: name, restored: target, fromReport: latest.reportId + "@" + latest.ver, digest: latest.digest,...effect, versions: candidates.length, note: "已从当前有效基线恢复原始字节，登记材料版本不变；用 gate 重验实际依据，必要时 --list 查看其他历史版本。" }
}

// —— §6.2.1 用户授权的 Lead 受控刷新（准备卡）——
// 只把用户确认的当前磁盘字节登记为待审基线：不替 Owner 编写文件、不声称技术正确、不代替评审或人工批准。
// 准备 = 锁内核对当前阶段/包/已批准可写范围/路径安全，稳定读取每条文件原始字节 SHA-256，
// 签发 kind=artifact-refresh 的确认卡（不改基线）；用户按实际答复的 decisionId 调 tw decide 确认后，
// 由 decide 的刷新分支做单次 journal 原子提交（决定 + Lead 刷新报告 + 受影响旧门作废）。
// 明确无候选时只结束被点名的不可恢复验收请求，留存原报告并请求本包重新取证。
async function assertRetakeNeeded(projectRoot,task,pkg,previous,gate){
  const original=pendingDecisionsOf(task).open.find(c=>c.kind==='human-gate'&&c.detail.decisionId===gate)?.detail
  if(!original||!previous||!original.sealClaims?.material?.some(m=>m.baseline?.reportId===previous.reportId&&m.baseline.ver===previous.ver))throw fail('DECISION_STALE','原验收卡不再绑定该包实际基线。')
  let unavailable=false
  for(const f of previous.files??[]){
    let snapshot=true,candidate=true
    try{await readSnapshotBytes(task.root,f.snapshotRef??'snapshots/'+f.digest+'.json',f.digest,f.digestAlgorithm)}catch{snapshot=false}
    try{await readStableArtifactBytes(projectRoot,f.path)}catch{candidate=false}
    if(!snapshot&&!candidate)unavailable=true
  }
  if(!unavailable)throw fail('USAGE','原材料仍可由有效快照恢复或有可读取候选，请走 restore 或普通刷新；不能无故退役原门。')
}
function retakeOperation(task,pkg,refresh){return {kind:'retakeMaterial',actor:lead(task),target:stageResource(task,'gate',['retake',refresh.replaces]),scope:{package:pkg,baseline:{reportId:refresh.previousReportId,ver:refresh.previousVer},range:refresh.range,reason:refresh.reason,...(refresh.purpose?{purpose:refresh.purpose,expertRef:refresh.expertRef,evidence:refresh.evidence,effect:refresh.effect}:{})}}}
async function expertRetakeSpec({projectRoot,task,pkg,previous,range,retake,evidence}){
  const original=pendingDecisionsOf(task).open.find(c=>c.detail.decisionId===retake)?.detail
  const technical=original&&technicalCardState(task,original)
  if(!technical?.fresh||technical.source.technical!=="need-more-evidence"||!previous||!technical.source.reviewBaseline.some(b=>(b.package??null)===pkg&&b.reportId===previous.reportId&&b.ver===previous.ver))throw fail("DECISION_STALE","定向补证只能绑定当前新鲜 Expert 缺证结论及实际被审包。")
  const validList=list=>Array.isArray(list)&&list.every(x=>typeof x==="string"&&x.trim())&&new Set(list).size===list.length
  if(!recordObject(evidence)||Object.keys(evidence).length!==2||!validList(evidence.paths)||!(refFormat(task.journal)?Array.isArray(evidence.checks)&&evidence.checks.every(c=>recordObject(c)&&Object.keys(c).length===1&&(isCheckId(c.ref)||typeof c.new==="string"&&c.new.trim()))&&new Set(evidence.checks.map(digestValue)).size===evidence.checks.length:validList(evidence.checks))||!(evidence.paths.length||evidence.checks.length))throw fail("USAGE","--evidence 需要唯一字面路径与检查名的 {paths,checks} 两数组，至少一项。")
  const paths=evidence.paths.map(p=>normalizeProjectPath(p))
  if(paths.includes(null)||new Set(paths).size!==paths.length)throw fail("USAGE","补证路径须为精确合法文件；不能给目录或别名。")
  const narrow=paths.map(p=>{const kinds=[...new Set(range.filter(w=>writableMatch([w],p)).map(w=>w.artifactKind))];if(kinds.length!==1)throw fail("AUTH_KEY_REQUIRED","补证路径无唯一已批准类型："+p);return {path:p,artifactKind:kinds[0]}})
  await verifyWritablePaths(projectRoot,encodeRange(narrow))
  if(!task.packages?.length){const s=ownerScopeState(task);if(s.outstanding&&(s.stale||!writableIncludes(parseWritableScope(s.outstanding.range),narrow)))throw fail("AUTH_KEY_REQUIRED","取证不能扩大尚未完成的材料回应范围。")}
  const verified=await verifyStageArtifacts(projectRoot,task,currentStageOf(task.journal,task.scope)),view={...task,artifactVerification:verified},p=stageProjection(view),failure=planFailureActions(view,p)
  let effect="publishMaterial",recheck
  const modern=refFormat(task.journal),checks=modern?evidence.checks.map(c=>c.ref??c.new):evidence.checks
  if(modern){const defs=frozenCheckCatalog(task,{package:pkg},p);for(const c of evidence.checks)if(c.ref&&!defs.some(r=>r.checkId===c.ref))throw fail("USAGE","补证 C 不属于该观察包的当前目录："+c.ref)}
  if(evidence.checks.some(c=>p.failures.some(f=>f.package===pkg&&(modern?f.failureRef.checkId===c.ref:f.name===c)))){
    recheck=failure.rechecks.get(pkg)
    if(paths.length||!recheck||!sameValue([...checks].sort(),recheck.checks.map(checkRefIdentity).sort()))throw fail("USAGE","已有失败的指定复验须等待真实修复及同版依据，且只选择本包实际完整复验清单，不混用材料发布。")
    effect="recordRecheck"
  }
  return {purpose:"expert-evidence",expertWait:technical.source,expertRef:reportEvidence(task,technical.report,"review"),contractRefs:contractRequirements(task,[pkg]),evidence:{paths,checks:evidence.checks},range:narrow,effect,...(recheck?{recheck}:{})}
}
async function prepareRetake({projectRoot,task,name,pkg,previous,range,reason,retake,pathsJson,evidence}){
  if(pathsJson!==null)throw fail('USAGE','重新取证没有候选清单；有候选时走普通刷新。')
  const directed=evidence!==undefined?await expertRetakeSpec({projectRoot,task,pkg,previous,range,retake,evidence}):null
  if(!directed)await assertRetakeNeeded(projectRoot,task,pkg,previous,retake)
  const stage=currentStageOf(task.journal,task.scope),refresh={stage,retake:true,replaces:retake,previousReportId:previous.reportId,previousVer:previous.ver,previousFiles:previous.files,files:[],range,reason,...(directed??{})}
  const binding=withReplacement(task,withEvidenceReads(task,refreshBinding(task,pkg,directed?.range??[],previous,stageProjection(task),[...bindingInputs(task,pkg),...(directed?[directed.expertRef,...directed.contractRefs]:[])])),retake),open=pendingDecisionsOf(task).open
  const same=open.find(c=>c.kind==='artifact-refresh'&&sameValue(c.detail.refresh,refresh)&&sameValue(c.detail.resourceBinding,binding));if(same)return confirmationReceipt(projectRoot,task,same.detail)
  const conflict=await conflictOf(projectRoot,binding,open);if(conflict)throw fail('DECISION_PENDING','原验收请求或实际包资源已由待决卡 '+conflict+' 占用。')
  const authority=describeAuthority(task,retakeOperation(task,pkg,refresh)),detail={protocol:PROTOCOL,kind:'artifact-refresh',authority,decisionId:'rt-'+randomBytes(5).toString('hex'),stage,package:pkg,gateId:null,refresh,resourceBinding:binding,choices:[{n:1,label:directed?'确认定向补证':'确认原范围重新取证',grant:'confirm-retake',desc:directed?'替代本张专家待决卡，原材料及其他卡保持；按具体证据任务、真实权限与余量执行':'结束原不可恢复验收请求；原材料及历史保留，按真实权限和剩余额度派原包重新取证'},{n:2,label:'取消',grant:'cancel-refresh',desc:'不改变原门或材料'}]}
  freezeConfirmationFacts(detail,{title:directed?'Expert 缺证：定向补证':'原验收请求不可恢复：重新取证',stage,target:pkg??'单 Owner',resourceBinding:binding,effect:refresh,authority})
  await appendEventsUnlocked(task,[{type:'decision-issued',detail}]);return confirmationReceipt(projectRoot,task,detail)
}
async function decideRetake({projectRoot,task,name,pending,picked,submitter}){
  const pkg=pending.package??null,refresh=pending.refresh,projection=stageProjection(task),previous=projection.material.get(pkg)?.report
  if(picked.grant!=='confirm-retake'||!bindingCurrent(task,pending.resourceBinding,pkg,projection))throw fail('DECISION_STALE','原取证资源已变化，重新核对。')
  await assertBindingConflictFree(projectRoot,task,pending)
  const snapshot=currentConfirmedIntake(task)?.snapshot
  if(!snapshot)throw fail("DECISION_STALE","实际阶段合同尚不可核验。")
  let directed=null
  if(refresh.purpose==="expert-evidence"){
    directed=await expertRetakeSpec({projectRoot,task,pkg,previous,range:approvedRange(task,snapshot,pkg),retake:refresh.replaces,evidence:refresh.evidence})
    if(Object.entries(directed).some(([k,v])=>!sameValue(v,refresh[k])))throw fail("DECISION_STALE","补证的实际依据、内容或范围已变化。")
  }else{
    await assertRetakeNeeded(projectRoot,task,pkg,previous,refresh.replaces)
    if(!sameValue(approvedRange(task,snapshot,pkg),refresh.range))throw fail("DECISION_STALE","原包写界已变化。")
    requireAuthorized(task,{kind:'dispatch',actor:lead(task),target:stageResource(task,'package',[pkg??'(solo)'],pkg)})
  }
  await assertCardWriters(task,pkg,refresh.range)
  const source={kind:'humanChoice',choiceRef:pending.decisionId,selection:choiceSelection(pending,picked),submittedBy:submitter},auth=requireAuthorized(task,{...retakeOperation(task,pkg,refresh),actor:human(task),humanChoice:source})
  if(!sameValue(auth.requested,pending.authority.requested))throw fail('DECISION_STALE','实际取证授权与所呈卡不一致。')
  const request={requestId:pending.decisionId,stage:projection.stage,package:pkg,packageLife:previous.packageLife,stageEntrySeq:projection.stageEntrySeq,baseline:reportEvidence(task,previous),replaces:refresh.replaces,range:refresh.range,source,authorizedEffects:auth.requested,...(directed??{})}
  if(refFormat(task.journal)&&request.evidence){let row=0;request.checkDefinitions=[];request.evidence={paths:request.evidence.paths,checks:request.evidence.checks.map(c=>{if(c.ref)return c.ref;const def={checkId:"C"+(task.journal.length+3)+"."+(++row),description:c.new};request.checkDefinitions.push(def);return def.checkId})}}
  await appendEventsUnlocked(task,[{type:'decided',detail:{decisionId:pending.decisionId,choiceN:picked.n,grant:picked.grant,submittedBy:submitter}},{type:'decided',detail:{decisionId:refresh.replaces,disposition:"superseded",reason:'Human 确认原范围重新取证'}},{type:'artifact-retake-requested',detail:request}])
  return {ok:true,task:name,decisionId:pending.decisionId,choice:picked.label,request,next:'run'}
}
async function cmdRefreshArtifacts({projectRoot,name,pkg=null,pathsJson=null,reason=null,retake=null,evidence}){
  if(typeof reason!=='string'||!reason.trim())throw fail('USAGE','刷新需真实用户方向及非空原因。')
  const {workflow,policy}=await loadDefinitions(projectRoot),initial=await loadTask(projectRoot,name,{workflow,policy})
  return withTaskWrite(initial, async()=>{
    const task=await loadTask(projectRoot,name,{workflow,policy}),stage=currentStageOf(task.journal,task.scope),snapshot=currentConfirmedIntake(task)?.snapshot
    if(!snapshot)throw fail('INTAKE_UNCONFIRMED','先确认当前任务合同，再准备有范围的刷新。')
    if(task.journal.some(e=>e.type==='task-completed'))throw fail('TASK_COMPLETED','已完成任务不可刷新。')
    if(task.packages?.length?!task.packages.some(p=>p.id===pkg):pkg!==null)throw fail('USAGE','刷新必须准确点名当前包（单 Owner 不传 package）。')
    const previous=stageProjection(task).material.get(pkg)?.report??null,range=approvedRange(task,snapshot,pkg)
    if(retake!==null)return prepareRetake({projectRoot,task,name,pkg,previous,range,reason,retake,pathsJson,evidence})
    if(evidence!==undefined)throw fail("USAGE","--evidence 仅用于 Expert 缺证的定向补证。")
    let paths=pathsJson===null?previous?.files?.map(f=>f.path):parseJsonArg(pathsJson,'--paths-json')
    const pathsError=(message,rule='refresh-paths')=>fail('USAGE',message,{issues:[{flag:'--paths-json',rule}]})
    if(pathsJson!==null&&(!Array.isArray(paths)||paths.some(p=>typeof p!=='string'||!p.trim())))throw pathsError('刷新候选须为完整路径字符串数组。','json-shape')
    if(Array.isArray(paths))paths=paths.map(p=>normalizeProjectPath(p))
    if(!Array.isArray(paths)||paths.some(p=>p===null||!p.trim())||new Set(paths).size!==paths.length||!previous&&!paths.length)throw pathsError('刷新须声明真实、唯一、合法的完整候选清单。')
    paths=[...paths].sort();const files=[]
    for(const rel of paths){
      const matched=writableMatch(range,rel);if(!matched||rel.endsWith('/'))throw pathsError('候选路径不在已批准写界：'+rel,'refresh-file')
      let bytes
      try{await inspectWritableIdentity(projectRoot,rel);bytes=await readStableArtifactBytes(projectRoot,rel)}catch(error){
        // 合法范围不意味着候选是实际可读文件；保留物理路径保护和非法候选的同步参数纠正入口。
        if(['ARTIFACT_PATH_ESCAPE','ARTIFACT_NOT_FILE','ARTIFACT_MISSING','ARTIFACT_UNSTABLE'].includes(error.code))throw pathsError('刷新候选无法核验为实际文件：'+rel+'（'+error.message+'）','refresh-file')
        throw error
      }
      files.push({path:rel,kind:matched.artifactKind,digest:digestBytes(bytes),digestAlgorithm:BYTES_DIGEST_ALGORITHM})
    }
    const open=pendingDecisionsOf(task).open,gate=open.find(c=>c.kind==='human-gate')?.detail.decisionId??open.find(c=>technicalCardState(task,c.detail)?.fresh&&technicalCardState(task,c.detail).source.reviewBaseline.some(b=>(b.package??null)===pkg))?.detail.decisionId??null
    const refresh={stage,previousReportId:previous?.reportId??null,previousVer:previous?.ver??null,previousFiles:previous?.files??[],files,reason,replaces:gate}
    const authority=describeAuthority(task,{kind:'refresh',actor:lead(task),...materialReplacement(task,pkg,files,previous)})
    const binding=withAuthorityBinding(task,withReplacement(task,withEvidenceReads(task,refreshBinding(task,pkg,files,previous,stageProjection(task),bindingInputs(task,pkg))),gate),authority)
    const same=open.find(c=>c.kind==='artifact-refresh'&&sameValue(c.detail.refresh,refresh)&&sameValue(c.detail.resourceBinding,binding));if(same)return confirmationReceipt(projectRoot,task,same.detail)
    const conflict=await conflictOf(projectRoot,binding,open)??(gate?open.find(c=>(c.detail.refresh?.replaces??c.detail.replaces)===gate)?.detail.decisionId:null);if(conflict)throw fail('DECISION_PENDING','本次实际资源与待决卡 '+conflict+' 冲突；先答复或安全取消原卡。')
    const detail={protocol:PROTOCOL,authority,kind:'artifact-refresh',decisionId:'rf-'+randomBytes(5).toString('hex'),gateId:null,stage,package:pkg,refresh,resourceBinding:binding,choices:[{n:1,label:'确认刷新',grant:'confirm-refresh',desc:'将所见完整清单登记为待审新版，实际替代的旧门不再适用'},{n:2,label:'取消',grant:'cancel-refresh',desc:'不改变任何基线或其他卡'}]}
    if(!gate&&!authority.missing.length)return decideRefreshCard({projectRoot,task,name,pending:detail,picked:detail.choices[0],byKeys:true})
    freezeConfirmationFacts(detail,{title:'刷新待审基线',stage,target:pkg??'单 Owner',resourceBinding:binding,effect:refresh,authority})
    await appendEventsUnlocked(task,[{type:'decision-issued',detail}]);return confirmationReceipt(projectRoot,task,detail)
  })
}

function lastOwnerWritable(task, stageId) {
  const opened = task.journal.filter((e) => e.type === "task-opened").map((e) => e.detail?.entry).filter((entry) => typeof entry === "string" && entry)
  const entry = task.scope?.entry ?? opened[0]
  const stages = new Set((task.workflow?.stages ?? []).map((stage) => stage.id))
  if (typeof entry !== "string" || !entry || (stages.size && !stages.has(entry)) || opened.some((value) => value !== entry)) return null
  let current = entry
  let writable = null
  for (const e of task.journal) {
    if (e.type === "stage-advanced") {
      const { from, to } = e.detail ?? {}
      if ((from != null && from !== current) || typeof to !== "string" || !to || (stages.size && !stages.has(to))) return null
      current = to
    } else if (e.type === "dispatched" && e.detail?.role === "owner") {
      const declared = e.detail.stage
      if (declared != null && declared !== current) return null
      if (stageId == null || current === stageId) writable = Array.isArray(e.detail.writable) ? e.detail.writable : []
    }
  }
  return writable
}

// §6.2 阶段级实时核验：稳定读取当前阶段各包有效基线清单的磁盘字节并核对摘要。
// run/gate 只读展示用；dispatch-plan 在锁内推导前重算（advance/complete 前的核验结果经
// artifactVerification 传入 deriveTask → gateCheck，磁盘不一致时阶段不推进）。
async function verifyStageArtifacts(projectRoot,task,stageId){
  const view={...task,intent:authorizedEffectiveIntent(task)},projection=stageProjection(view)
  const refs=[...projection.material.values()].map(b=>reportEvidence(view,b.report)).concat(projection.inputs,projection.checks)
  // 不读取待替换的旧评审作为新派单输入；技术复评可正常针对材料新版。
  // 设计审查门实际封设计正文，而非只核审查摘要；同样读取所用的全部下层证据字节。
  const targetKind=task.workflow.gates?.find(g=>g.stage===stageId&&g.requirement==="required")?.artifactKind
  for(const report of projection.evidence.materials.values())if(targetKind&&(report.files??[]).some(f=>f.kind===targetKind))refs.push(reportEvidence(view,report))
  const files=evidenceFiles(view,refs,{currentOnly:true})
  try{return await verifyArtifactBytes({projectRoot,files,taskRoot:task.root})}catch(error){return {ok:false,mismatches:[{path:null,reason:"核验读取失败："+String(error?.message??error)}]}}
}

// §6.3 blockedPackages 只读证据：包名、blocked 报告 key/version 与摘要（--blocked-ref 引用源）。
function blockedEvidenceOf(task, stageId) {
  const multi = Array.isArray(task.packages) && task.packages.length
  const blockedSet = effectiveBlockedSet({ journal: task.journal, reports: task.reports.filter((r) => r.stage === stageId), packages: multi ? task.packages : null })
  return [...blockedSet.entries()].map(([pkg, report]) => ({
    package: pkg,
    dispatchKey: report.dispatchKey ?? null,
    reportVersion: report.ver ?? 1,
    ref: (report.dispatchKey ?? "unknown") + "#v" + (report.ver ?? 1),
    summary: String(report.payload?.summary ?? ""),
  }))
}

// F3 作废恢复边：tw retire（仅 Lead；命令面）。只增 dispatch-superseded {waveId, reason}（detail 不含 at，事件顶层已有 at）。
// 幂等矩阵：重复 retire 幂等返回；未知 waveId / 已结波 / 缺 reason 拒绝并附恢复指引（附当前未结波清单）。
// 已交付报告保留为审计事实、不参与推导（投影/快照/依赖/耗尽/回溯统一排除 superseded 波）；
// 保留该波映射供宿主核验旧写者；作废 key 由 supersededKeys 排除续派与交付。
async function cmdRetire({ projectRoot, name, wave, reason, direction }) {
  if (!wave || !/^wv\d+$/.test(wave)) throw fail("USAGE", "retire 需要 --wave <wvN>（当前未结波见 wait-inflight 卡）", { issues: [{ flag: "--wave", rule: "retire-wave" }] })
  if (!reason || !reason.trim()) throw fail("USAGE", "retire 需要 --reason <作废原因>", { issues: [{ flag: "--reason", rule: "retire-reason" }] })
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  const initial = waveGroups(task0.journal).find((group) => group.waveId === wave)
  const initialInflight = inflightBatch({ journal: task0.journal, reports: task0.reports })
  const initialHint = initialInflight ? "当前未结波：" + (initialInflight.waveId ?? "历史派单 " + initialInflight.open[0].key) : "当前无未结波"
  if (!initial) throw fail("RETIRE_UNKNOWN_WAVE", "未知波 " + wave + "；" + initialHint + "。请核对 wait-inflight 卡后重试。")
  if (initial.keys.some((key) => typeof key !== 'string' || !key) || new Set(initial.keys).size !== initial.keys.length) throw fail('STATE_CORRUPT', '波内派单 key 缺失或重复，不能确定锁集合；请先核对账本。')
  // 与宿主对账使用同一路径及 key 字典序；先全部投递锁，最后才短持 task.lock，绝不反向等待。
  const keys = [...initial.keys].sort()
  const withKeys = async (index, action) => index === keys.length
    ? action()
    : withOwnerLock(dispatchLockPath(projectRoot, name, keys[index]), () => withKeys(index + 1, action))
  return withKeys(0, () => withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const group = waveGroups(task.journal).find((g) => g.waveId === wave)
    if (!group || JSON.stringify([...group.keys].sort()) !== JSON.stringify(keys)) throw fail('RETIRE_RETRY', '等待投递锁期间波的派单集合已变化；未作废，请重读任务事实再重试。')
    const registry = await readRegistry(task)
    if (task.journal.some((e) => e.type === 'dispatch-superseded' && e.detail?.waveId === wave)) {
      return { ok: true, task: name, wave, idempotent: true, writerSafety: writerSafetyOf(task, registry, null, new Set(keys)), note: '该波此前已作废；旧写者仍须核实停写或撤权。' }
    }
    const settled = new Set([...task.reports.map((r) => r.dispatchKey), ...abortedKeys(task.journal)])
    if (keys.every((key) => settled.has(key))) {
      const active = inflightBatch({ journal: task.journal, reports: task.reports })
      throw fail('RETIRE_SETTLED_WAVE', '波 ' + wave + ' 已全部交付或结清（未创建）；retire 仅适用于未结波。' + (active ? '当前未结波：' + (active.waveId ?? active.open[0].key) : '当前无未结波'))
    }
    if(registry.corrupt)throw fail('AGENTS_STATE_CORRUPT','作废前必须核验权威映射簿，不按无会话处理。')
    const entries=keys.map(key=>task.journal.filter(e=>e.type==='dispatched'&&e.detail.key===key)),targets=entries.map(es=>es[0]?.detail.sessionResource)
    if(entries.some(es=>es.length!==1)||targets.some(r=>!r))throw fail('STATE_CORRUPT','原派单或会话资源缺失/重复，不能退役。')
    const actual=entries.map(es=>es[0]),supplied=direction?.fields?.retire,baseClaim={wave,reason},rows=supplied?.unmapped??[]
    if(supplied!==undefined&&(!recordObject(supplied)||supplied.wave!==wave||supplied.reason!==reason||Object.keys(supplied).some(k=>!['wave','reason','unmapped'].includes(k))||!Array.isArray(rows)))throw fail('USAGE','退役认领须与本次实际 wave/reason 及逐单缺项一致。')
    const byKey=new Map();for(const row of rows){if(!recordObject(row)||!keys.includes(row.key)||byKey.has(row.key)||typeof row.basis!=='string'||!row.basis.trim()||(row.neverSent===true?Object.keys(row).some(k=>!['key','neverSent','basis'].includes(k)):typeof row.agent!=='string'||!row.agent.trim()||row.agent!==row.agent.trim()||Object.keys(row).some(k=>!['key','agent','basis'].includes(k))))throw fail('USAGE','每个原 key 只可声明真实原会话及投递依据，或逐单 neverSent:true 与核实依据。');byKey.set(row.key,row)}
    const nextRegistry={...registry.agents,mappings:{...registry.mappings}},writerEvidence=[],missing=[],mapEvents=[];let simulated={...task,journal:[...task.journal]}
    const stageUses=events=>{mapEvents.push(...events);simulated={...simulated,journal:[...simulated.journal,...events.map((e,i)=>({...e,seq:simulated.journal.length+i+1}))]}}
    for(const e of actual){const d=e.detail,key=d.key,row=byKey.get(key),reported=task.reports.some(r=>r.dispatchKey===key)||task.journal.some(ev=>ev.type==='report-committed'&&ev.detail.dispatchKey===key),activity=task.journal.some(ev=>ev.type==='writer-activity'&&ev.detail.key===key),mapped=nextRegistry.mappings[key]
      if(d.role==='owner'&&(!Array.isArray(d.writable)||d.writable.some(w=>!w||typeof w.path!=='string'||!validWritableSpec(w.path+':'+w.artifactKind))))throw fail('STATE_CORRUPT','原写界不可核验：'+key)
      const noWriter=d.role!=='owner'||d.writable.length===0||abortedKeys(task.journal).has(key),controlled=controlledDispatch(d)&&Boolean(mapped||d.expectedAgentId||d.deterministicTargetId)&&(!reported&&!activity||mapped||d.expectedAgentId)
      if(noWriter||mapped||controlled){if(row)throw fail('USAGE','该 key 没有待补缺项或已有原映射：'+key);writerEvidence.push({key,writable:d.writable??[],...(mapped?{agent:mapped}:{})});continue}
      if(!row){missing.push({key,package:d.package,reported,activity,exit:reported?'部分交付波须在退役中凭原投递记录补原会话':'已发先用普通 agent-map；确未发须 Human 逐单举证'});continue}
      if(row.neverSent===true){if(reported||activity||/^(?:没有|未收到|无|缺少)\s*(?:ACK|ack|收单|会话|回应)|^(?:不在线|not online|no ACK)$/i.test(row.basis.trim()))throw fail('RETIRE_EVIDENCE_INVALID','该 key 已有报告/活动，或仅缺 ACK/不在线，不构成从未发出证明：'+key);writerEvidence.push({key,writable:d.writable,neverSent:true,basis:row.basis,quote:direction.quote})}
      else{if(!reported)throw fail('RETIRE_EVIDENCE_INVALID','尚未报告的已发单须用普通 agent-map 核实原接收者。');const problem=mappingTargetProblem(task,nextRegistry,e,row.agent,{supplement:true});if(problem)throw fail(problem.code,problem.message);const auth=requireAuthorized(simulated,{kind:'mapAgent',actor:lead(task),target:d.sessionResource});stageUses(keyUseEvents(auth,'retire-map:'+key));nextRegistry.mappings[key]=row.agent;writerEvidence.push({key,writable:d.writable,agent:row.agent,basis:row.basis})}
      byKey.delete(key)
    }
    if(missing.length)throw fail('RETIRE_EVIDENCE_REQUIRED','整波可写派单存在未核实原接收者；补实际映射或逐单确认确未发出。',{card:{retireMissing:missing}})
    const source=supplied?{kind:'caller-reported',quote:direction.quote,claim:{...baseClaim,unmapped:rows,dispatchKeys:keys}}:null,operation={kind:'retire',actor:lead(task),target:targets},auth=source?authorizeConfirmedEffect(simulated,operation,source):requireAuthorized(simulated,operation)
    const changed=!sameValue(nextRegistry.mappings,registry.mappings)
    await appendEventsUnlocked(task,[...(changed?[{type:'registry-committed',detail:{registry:nextRegistry}}]:[]),...mapEvents,{type:'dispatch-superseded',detail:{waveId:wave,reason,writerEvidence,authorizedEffects:auth.requested,keyUses:auth.keyUses,...(source?{source}:{})}},...keyUseEvents(auth,'retire:'+wave)])
    if(changed)await atomicJson(path.join(task.root,'agents.json'),nextRegistry)
    // 作废只影响有效基线，不删除映射：原 sessionId 是后续核对旧写者是否仍在运行的必要证据。
    const afterRetire = await loadTask(projectRoot, name, { workflow, policy })
    const rebuilt = await rebuildArtifacts(task.root, afterRetire.reports, afterRetire.journal)
    await atomicJson(path.join(task.root, 'artifacts.json'), { items: rebuilt.items, journalSeq: afterRetire.journal.length })
    const writerSafety = writerSafetyOf(afterRetire, { ...registry,mappings:nextRegistry.mappings }, null, new Set(keys))
    return { ok: true, task: name, wave, supersededKeys: keys, writerSafety, note: '整波已作废并回退有效基线；旧映射和文件保留。未证实旧写者停写或撤权时，不得自动向重叠范围派新 Owner；无法证明时人工核对。' }
  }))
}

// F9 既有任务迁移（追加式，B4）：为无 waveId 事实的既有派发追加 wave-assigned {waveId, dispatchKeys[], at} 映射事件，
// 不改写既有 journal 行与报告文件（与 journal 只增不改、报告不可变一致）；投影经 join 解析。
// 合并规则（B6/R10-T13）：以最近 stage-advanced 事件为界（不跨阶段并波），同 (kind, role, round) 且 package 互不相同的
// 合并为一个波；package 相同（同轮重复派发）各自成波；package=null 一律各自成波；按序赋 wv1…wvN（新号从 max(wvN) 接续）。
// 幂等：已赋号派发跳过，重跑不重复赋号；中断重跑等价（半迁移 journal 可续跑至完整）。
// 四类恢复（B6）：零报告/单报告按投影自然收敛；同 digest 多报告机械合并；不同 digest 多报告出用户选择卡保留一版、
// 其余写 dispatch-superseded（未经评审的内容不得混入收敛基线）。迁移输出「迁移前后投影对比」作为现场机械验收证据。
// 新协议没有旧事实可原地迁移；旧任务在命令分派前已经拒绝写入。
async function cmdMigrate({projectRoot,name}){
  const {workflow,policy}=await loadDefinitions(projectRoot)
  await loadTask(projectRoot,name,{workflow,policy})
  return {ok:true,task:name,protocol:PROTOCOL,changed:false,next:'run',note:'当前是 keyseal/1，不执行历史协议迁移。'}
}

async function cmdRoute({projectRoot,name,route,decision,basis,direction}){
  const {workflow,policy}=await loadDefinitions(projectRoot)
  const initial=await loadTask(projectRoot,name,{workflow,policy})
  return withTaskWrite(initial, async()=>{
    const task=await loadTask(projectRoot,name,{workflow,policy})
    if(!currentConfirmedIntake(task)?.snapshot)throw fail("INTAKE_UNCONFIRMED","先确认任务合同，再登记明确路线。")
    const stage=currentStageOf(task.journal,task.scope),fork=workflow.stages.find(s=>s.id===stage)?.route
    if(fork?.feature!==route||task.scope.completion?.mode==='through-stage')throw fail("USAGE","当前实际分叉不适用该路线，直接介入或阶段终点不登记上一分叉。")
    if(decision==='skip'&&!basis?.trim())throw fail("USAGE","显式 skip 须给非空可定位依据。",{issues:[{rule:"route-basis"}]})
    const projected=routeProjection({...task,stageId:stage,intent:authorizedEffectiveIntent(task)})
    if(projected?.state==='blocked')throw fail(projected.code??"STATE_CORRUPT",projected.reason)
    const request=projected.request??{stage,feature:route,values:[decision]}
    const problem=routeChoiceProblem(route,request,decision,basis,policy)
    if(problem)throw fail("ROUTE_REQUIRED",problem+" 先由 Human 核对实际指定和策略。")
    const target={stage,route,choice:decision,basis:basis??null,stageEntrySeq:stageEntrySeqOf(task.journal),requestVersion:projected.version,...(!projected.request?{requestCreated:request}:{})}
    const open=pendingDecisionsOf(task).open
    const same=open.find(c=>c.detail.kind==='route-choice'&&sameValue(c.detail.routeSelection,target))
    if(same)return {ok:true,task:name,stage,status:"awaiting-user",next:"decide",...cardOf(same)}
    const replacement=open.find(c=>c.kind==='human-gate')?.detail.decisionId??null
    const routeResource=stageResource(task,'route',[route]),binding=withReplacement(task,{taskInstance:taskInstanceOf(task),stageEntrySeq:stageEntrySeqOf(task.journal),reads:[routeResource],writes:[routeResource]},replacement)
    const conflict=await conflictOf(projectRoot,binding,open);if(conflict)throw fail('DECISION_PENDING','实际分叉或原验收请求与待决卡 '+conflict+' 冲突。')
    if(projected.state==='selected'&&projected.decision.choice===decision&&projected.decision.basis===(basis??null))return {ok:true,task:name,route,decision,idempotent:true,next:'run'}
    if(projected.request&&!target.requestCreated&&!open.some(c=>c.kind==="human-gate")){
      try{const auth=requireAuthorized(task,{kind:"recordRoute",actor:lead(task),target:stageResource(task,"route",[route]),scope:{choice:decision}});await appendEventsUnlocked(task,[{type:"route-recorded",detail:{...target,proof:{mode:"permission",keys:auth.keyUses}}},...keyUseEvents(auth,"route:"+target.stageEntrySeq)]);return {ok:true,task:name,route,decision,next:"run"}}catch(error){if(error.code!=="AUTH_KEY_REQUIRED")throw error}
    }
    // 方向只认领用户能看到的语义值；内部阶段序和指定版本由锁内投影填写。
    if(direction&&sameValue(direction.fields.routeSelection,routeSelectionClaim(target))){
      requireAuthorized(task,{kind:"recordRoute",actor:human(task),humanChoice:{kind:"caller-reported",quote:direction.quote},target:stageResource(task,"route",[route])})
      const events=[{type:'route-recorded',detail:{...target,requestVersion:target.requestCreated?task.journal.length+1:target.requestVersion,proof:{mode:'caller-reported',quote:direction.quote}}}]
      if(replacement)events.push({type:'decided',detail:{decisionId:replacement,disposition:"superseded",reason:'Human 明示改判'}})
      await appendEventsUnlocked(task,events);return {ok:true,task:name,route,decision,next:'run'}
    }
    if(open.some(c=>c.detail.kind==='route-choice'))throw fail('DECISION_PENDING','先处理已经签发的本分叉选择卡。')
    const detail={decisionId:'route-'+randomBytes(5).toString('hex'),kind:'route-choice',stage,gateId:null,routeSelection:target,replaces:replacement,resourceBinding:binding,reason:'确认'+route+'的本次实际选择：'+decision,choices:[{n:1,label:'确认路线',grant:'record-route',desc:'登记本次明确指定及选择，不走边'},{n:2,label:'取消',grant:'cancel',desc:'仅取消本候选，原指定和原选择保留'}]}
    await appendEventsUnlocked(task,[{type:'decision-issued',detail}])
    return {ok:true,task:name,status:'awaiting-user',next:'decide',...cardOf({detail}),routeSelection:target,replaces:replacement}
  })
}

// 意图修订（§3.5）：新增 rawRequirement/scope/acceptance/gaps 与 gap 答复；改值后确认指纹变化，
// 确认卡在下次 tw-dispatch / tw plan 时作废重签（这里只提示，不抢先签发第二张卡）。
// 修订规则由独立 intent 命令与人工门返工答复共同使用。
function normalizeNewGaps(gaps, existing, flag) {
  const occupied = new Set(existing.map((gap) => gap.id))
  const explicitId = (gap) => typeof gap?.id === "string" && gap.id.trim() ? gap.id.trim() : null
  for (const [index, gap] of gaps.entries()) {
    if (!gap || typeof gap.question !== "string" || !gap.question.trim()) throw fail("USAGE", flag + " 需要 JSON 对象且 question 为非空字符串", { issues: [{ flag, path: "[" + index + "].question", rule: "gap-shape" }] })
    const id = explicitId(gap)
    if (id && occupied.has(id)) throw fail("GAP_ID_DUPLICATE", "新增 gap ID 重复：" + shortLiteral(id), { issues: [{ flag, path: "[" + index + "].id", rule: "gap-duplicate" }] })
    if (id) occupied.add(id)
  }
  return gaps.map((gap, index) => {
    let id = explicitId(gap), n = existing.length + index + 1
    if (!id) {
      do { id = "g" + n++ } while (occupied.has(id))
      occupied.add(id)
    }
    return { id, question: gap.question.trim(), whyItMatters: typeof gap.whyItMatters === "string" ? gap.whyItMatters : "", proposedDefault: typeof gap.proposedDefault === "string" ? gap.proposedDefault : "", answer: typeof gap.answer === "string" && gap.answer.trim() ? gap.answer : null }
  })
}

function reviseIntent(original, { objective, risk, rawRequirement, replace, gaps = [], answerGap = null, answer = null }) {
  if (replace !== undefined) validateReplace(replace,{canonical:INTAKE_VERSION===REF_VERSION})
  const intent = structuredClone(original)
  const change = {}
  if (risk) {
    if (!COMMAND_SPECS.open.flags.risk.enum.includes(risk)) throw fail("USAGE", "--risk 只能是 normal | high | critical", { issues: [{ flag: "--risk", rule: "risk" }] })
    intent.risk = risk
    change.risk = risk
  }
  if (objective) { intent.objective = objective; change.objective = objective }
  if (typeof rawRequirement === "string" && rawRequirement.trim()) { intent.rawRequirement = rawRequirement; change.rawRequirement = "更新（原文已保留）" }
  for (const [key, value] of Object.entries(replace ?? {})) {
    if (key === "scopeNotes") intent.scope = { ...intent.scope, notes: value }
    else intent[key] = value
  }
  if (replace && Object.keys(replace).length) change.replace = replace

  if (gaps.length) {
    if (!Array.isArray(intent.gaps)) intent.gaps = []
    intent.gaps.push(...normalizeNewGaps(gaps, intent.gaps, "--add-gap"))
    change.addGaps = gaps.length
  }
  if (answerGap !== null || answer !== null) {
    if (typeof answerGap !== "string" || !answerGap.trim() || typeof answer !== "string" || !answer.trim()) throw fail("USAGE", "--answer-gap 与 --answer 必须成对且非空", { issues: [{ flag: "--answer-gap", rule: "gap-answer-pair" }] })
    if (!Array.isArray(intent.gaps)) intent.gaps = []
    const matches = intent.gaps.filter((gap) => gap.id === answerGap)
    if (!matches.length) throw fail("USAGE", "未知 gap id：" + shortLiteral(answerGap) + "（可用 tw status / 已签发确认卡核对现有问题）", { issues: [{ flag: "--answer-gap", rule: "gap-answer-unknown" }] })
    if (matches.length > 1) throw fail("GAP_ID_DUPLICATE", "现有 gap ID " + shortLiteral(answerGap) + " 对应多个问题：" + matches.map((g) => shortLiteral(g.question)).join("、") + "；不能猜测答复对象。", { issues: [{ flag: "--answer-gap", rule: "gap-answer-ambiguous" }] })
    matches[0].answer = answer
    change.answeredGaps = [answerGap]
  }
  if (sameValue(intent, original)) return null
  intent.revisions = Array.isArray(intent.revisions) ? intent.revisions : []
  intent.revisions.push({ seq: intent.revisions.length + 1, at: new Date().toISOString(), change })
  return intent
}

async function intentAmendment(task, before, params, direction,sourceSeq=task.journal.length+1) {
  let clausePreparation,originalPreparation
  if(refFormat(task.journal)){
    const input=requestedLists(params),request={kind:"intent",stageEntrySeq:stageEntrySeqOf(task.journal),params},current=listsOf(task.intent,task.packages),original=task.journal.findLast(e=>e.type==="intent-prepared"&&e.detail.intent&&sameValue(e.detail.clausePreparation?.request,request)),prior=original?.detail.clausePreparation
    const intact=prior&&Object.entries(prior.values).every(([f,v])=>sameValue(v,current[f]))&&['access','routeRequests'].every(k=>params[k]===undefined||sameValue(original.detail.intent[k],task.intent[k])&&!task.journal.some(e=>e.seq>original.seq&&(e.type==='intent-prepared'&&e.detail.intent&&!sameValue(e.detail.intent[k],original.detail.intent[k])||k==='routeRequests'&&e.type==='route-recorded'&&e.detail.requestCreated)))
    const continuous=intact&&!task.journal.some(e=>e.seq>original.seq&&e.type==='intent-prepared'&&e.detail.intent&&!Object.entries(prior.values).every(([field,value])=>sameValue(listsOf(e.detail.intent)[field],value)))
    const reuse=continuous?prior.values:null
    if(reuse)originalPreparation=original
    const prepared=prepareClauses({input,current,seq:sourceSeq,reuse})
    clausePreparation={request,values:prepared.values,declared:reuse?prior.declared:prepared.declared,direction:direction??null,...(reuse?{reused:true,sourceRepeated:!direction||task.journal.some(e=>e.seq>=original.seq&&e.type==='intent-prepared'&&sameValue(e.detail.clausePreparation?.request,request)&&sameValue(e.detail.clausePreparation?.direction,direction))}:{})}
    const bound=applyClauseValues(params,prepared.values);params={...params,replace:bound.replace,access:bound.access}
    if(params.routeRequests!==undefined){const next={...task.intent,...(params.replace??{})};params.routeRequests=bindRouteClauses(params.routeRequests,next,clausePreparation.declared)}
  }
  const changesExpert = params.expertReview !== undefined || params.expertStages?.length
  if (changesExpert) {
    if (!protectedIntake(task.scope?.intakeVersion) && !latestConfirmedIntake(task)?.snapshot) throw fail("USAGE", "本任务没有可核验的意图确认保护；历史资料只读，不能修改技术裁决设置。", { issues: [{ rule: "expert-unprotected" }] })
    if (inflightBatch(task)?.open.some((d) => d.role === "expert")) throw fail("USAGE", "技术裁决波仍在途，请先等其安全完成或按规则作废后再修改裁决设置。", { issues: [{ rule: "expert-inflight" }] })
  }
  let intent = reviseIntent(task.intent, params)
  if(params.routeRequests!==undefined||params.access!==undefined){
    intent??=structuredClone(task.intent)
    if(params.routeRequests!==undefined){
      const rows=validateRouteRequests(params.routeRequests,task.workflow,task.scope)
      for(const row of task.intent.routeRequests??[]){const original=[...(task.intent.acceptance??[]),...(task.intent.constraints??[])].find(c=>c.id===row.clauseRef),hard=[...(intent.acceptance??[]),...(intent.constraints??[])];if((row.obligation||original)&&!rows.some(x=>sameValue(x,row))&&hard.some(c=>c.id===row.clauseRef||clauseText(c)===(original?.text??row.obligation)))throw fail("ROUTE_OBLIGATION_REQUIRED","撤回路线前须同时依法修改仍有效的对应义务："+(row.clauseRef??row.obligation))}
      intent.routeRequests=rows
    }
    if(params.access!==undefined)intent.access=resolveAccessSelections(task,normalizeAccess(params.access))
    if(!sameValue(intent,task.intent)&&intent.revisions.length===task.intent.revisions.length)intent.revisions.push({seq:intent.revisions.length+1,at:new Date().toISOString(),change:{routeRequests:intent.routeRequests,access:intent.access}})
  }
  const touchedExpert = new Set()
  if (changesExpert) {
    const expert = reviseExpertReview(task.intent?.expertReview, params, task.workflow)
    if (params.expertReview !== undefined) touchedExpert.add("intent.expertReview.default")
    for (const spec of params.expertStages ?? []) touchedExpert.add("intent.expertReview.stages." + spec.split("=")[0])
    if (!sameValue(expert, task.intent.expertReview ?? null)) {
      // 与其他意图修订同批登记，不另开授权通道。
      if (!intent) {
        intent = structuredClone(task.intent)
        intent.revisions ??= []
        intent.revisions.push({ seq: intent.revisions.length + 1, at: new Date().toISOString(), change: {} })
      }
      if (expert) intent.expertReview = expert
      else delete intent.expertReview
      intent.revisions.at(-1).change.expertReview = expert
      for (const stage of Object.keys(task.intent.expertReview?.stages ?? {})) if (task.intent.expertReview.stages[stage] !== expert?.stages?.[stage]) touchedExpert.add("intent.expertReview.stages." + stage)
    }
  }
  if(intent&&sameValue(intent,task.intent))intent=null
  if(refFormat(task.journal)&&intent){const hard=[...intent.acceptance,...intent.constraints];if(intent.routeRequests?.some(r=>r.clauseRef&&!hard.some(c=>c.id===r.clauseRef)))throw fail("ROUTE_OBLIGATION_REQUIRED","实际路线仍指向已撤条款，须同次核对并修改路线请求。") }
  let after = intent ? intakeSnapshot({ task: { ...task, intent }, roles: before.roles, packages: task.packages }) : before
  if(params.checkScopeChanges!==undefined){
    const projection=stageProjection(task),confirmed=currentConfirmedIntake(task),original=originalPreparation?.detail.clausePreparation?.scopeChanges
    // 仅同一连续声明的真实后版可重放；相同局部序/理由不能代表另一条新增 O。
    let already=refFormat(task.journal)&&scopeChangesRetained(original,params.checkScopeChanges,projection,after)
    if(already&&!original.every(c=>activeScopeChanges(task).some(e=>sameValue(e.detail.change,c)))){
      // 未决的原准备尚未产生 check-scope-changed；仍须用原受权前版核本次完整差额。
      if(confirmed)already=false
      else {try{validateScopeChanges(original,projection,latestConfirmedIntake(task)?.snapshot,after)}catch{already=false}}
    }
    const changes=already?[]:proposeScopeChanges(params.checkScopeChanges,projection,confirmed?.snapshot,after)
    if(clausePreparation)clausePreparation.scopeChanges=already?original:changes
    if(changes.length){intent??=structuredClone(task.intent);intent.checkScopeChanges=[...(intent.checkScopeChanges??[]),...changes]}
    after=intakeSnapshot({task:{...task,intent:intent??task.intent},roles:before.roles,packages:task.packages})
  }
  if(params.access!==undefined){const validatedAccess=validateAccessRequest(task,after,{prepared:Boolean(task.packages?.length||stageWritable({...task.scope,firstWritable:after.firstWritable,writableByStage:after.writableByStage},task.scope.entry,currentStageOf(task.journal,task.scope)))});await validateSuccessorPaths(task.projectRoot??path.resolve(task.root,"../../.."),validatedAccess.successors)}
  await guardExecutionChange(task, before, after)
  const fields = { objective: "intent.objective", risk: "intent.risk", rawRequirement: "intent.rawRequirement", gaps: "intent.gaps", answerGap: "intent.gaps", answer: "intent.gaps", access:"intent.access",routeRequests:"intent.routeRequests" }
  const touched = new Set(Object.keys(params).filter((key) => params[key] != null && (!Array.isArray(params[key]) || params[key].length)).map((key) => fields[key]))
  if(params.checkScopeChanges!==undefined)touched.add("intent.checkScopeChanges")
  if(params.routeRequests!==undefined)touched.add("intent.routeRequests")
  if(params.access!==undefined)touched.add("intent.access")
  for (const key of Object.keys(params.replace ?? {})) touched.add(REPLACE_FIELDS[key])
  let event = clausePreparation?.sourceRepeated&&!intent&&sameValue(before,after)?null:intentPreparation(task, before, after, expandDirectionClauses(direction,after,clausePreparation), (field) => touched.has(field) || touchedExpert.has(field))
  if (intent) {
    event ??= { type: "intent-prepared", detail: { fingerprint: digestValue(after), changes: [] } }
    event.detail.intent = intent
  }
  if(event&&clausePreparation)event.detail.clausePreparation=clausePreparation
  return { intent: intent ?? task.intent, after, event, replayed:!event&&Boolean(clausePreparation?.reused) }
}

function parseIntentAmendment(amend, intent) {
  if (Object.hasOwn(amend, "replace")) validateReplace(amend.replace)
  const scalar = ["objective", "risk", "rawRequirement", "answerGap", "answer", "expertReview"]
  const list = ["gaps", "expertStages", "checkScopeChanges", "routeRequests"]
  if (!recordObject(amend) || !Object.keys(amend).length || Object.entries(amend).some(([key, value]) =>
    key === "replace"||key==="access"&&recordObject(value) ? false : scalar.includes(key) ? typeof value !== "string" || !value.trim() : !list.includes(key) || !Array.isArray(value) ||
      (!["gaps","checkScopeChanges","routeRequests"].includes(key) && value.some((item) => typeof item !== "string" || !item.trim())))) {
    throw fail("USAGE", "人工门返工的 amend 使用现行意图修订字段：objective/risk/rawRequirement/gaps/answerGap/answer/expertReview/expertStages 等，列表用 amend.replace 整槽替换，不使用退役追加键。history-only 旧任务只读，核实旧写者停写后另名开任务并重新授权。", { issues: [{ rule: "decide-amend" }] });
  }
  return amend
}

async function cmdIntent({ projectRoot, name, direction, ...params }) {
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const initial = await loadTask(projectRoot, name, { workflow, policy })
  return withTaskWrite(initial, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    if (deriveTask(task).status === "completed") return { ok: false, code: "TASK_COMPLETED", message: "任务已完成；目标变更请开新任务并引用归档名", fix: "tw open --name <new> --objective <...>" }
    const before = (await intakeState(task)).snapshot
    const { intent, event,replayed } = await intentAmendment(task, before, params, direction)
    if (event) await appendEventsUnlocked(task, [event])
    if (intent !== task.intent) await atomicJson(path.join(task.root, "intent.json"), intent)
    task.intent = intent
    const authorized = await reconcilePreparedIntake(task)
    if (authorized) return { ok: true, task: name, objective: intent.objective, constraints: intent.constraints, ...(newSemantics(intent) ? { semanticsVersion: 1, waivers: intent.waivers, acceptance: intent.acceptance, exclusions: intent.exclusions, scope: intent.scope } : {}), ...authorized }
    const intakeIssued = task.journal.some((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE)
    if(replayed){const pending=pendingDecisionsOf(task).open.find(c=>c.kind==='intent'&&c.detail.intakeFingerprint===digestValue(before)&&!confirmationProblem(c.detail));if(pending)return confirmationReceipt(projectRoot,task,pending.detail);const accepted=currentConfirmedIntake(task);if(accepted)return {ok:true,task:name,changed:false,replay:true,idempotent:true,...(accepted.decisionId?{decisionId:accepted.decisionId}:{}),objective:intent.objective,acceptance:intent.acceptance,constraints:intent.constraints,waivers:intent.waivers,exclusions:intent.exclusions,scope:intent.scope,rawRequirement:intent.rawRequirement??"",gaps:intent.gaps??[],semanticsVersion:intent.semanticsVersion}}
    // 多卡按 ID 独立答复；意图变更立即重签，不以其他待决卡为由延后确认。
    if (intakeIssued || Boolean(latestConfirmedIntake(task))) {
      // 用写盘后的最新 intent 重算指纹（task.intent 是进入命令时的快照，不能用于确认投影）。
      const updated = await loadTask(projectRoot, name, { workflow, policy, repair: true })
      const stateInfo = await intakeState(updated)
      if (needsIntakeResign(updated, stateInfo.fingerprint) && readyToSignIntake(updated, stateInfo.roles)) {
        const details = roleDetailsForCard(updated, stateInfo.roles, stateInfo.invalid)
        const card = await signIntakeApproval({ task: updated, workflow, roles: stateInfo.roles, details, profile: profileOf(updated), source: "role-registry" })
        return {
          ok: true, task: name, status: "awaiting-user", next: "decide", transition: "await-decision",
          ...await confirmationReceipt(projectRoot, updated, issuedDetail(updated, card.decisionId)),
          intakeRestaled: true,
          note: "意图已更新；意图确认卡已按新意图重签（确认前不派发）",
        }
      }
    }
    return {
      ok: true, task: name, objective: intent.objective, constraints: intent.constraints, exclusions: intent.exclusions,
      ...(newSemantics(intent) ? { semanticsVersion: 1, waivers: intent.waivers } : {}), rawRequirement: intent.rawRequirement ?? "", scope: intent.scope ?? {}, acceptance: intent.acceptance ?? [], gaps: intent.gaps ?? [],
      ...(intakeIssued ? { intakeRestaled: true } : {}),
      note: "意图已更新；后续派单将使用新值" + (intakeIssued ? "；确认卡将在下次 tw-dispatch / tw plan 时作废旧卡并重签（确认前不派发）" : ""),
    }
  })
}

async function cmdGate({projectRoot,name}){
  if(!await taskExists(projectRoot,name)){const archived=await archivedCard(projectRoot,name);if(archived){delete archived.next;archived.note="已归档，仅历史资料。";return archived}}
  const {workflow,policy}=await loadDefinitions(projectRoot),task=await loadTask(projectRoot,name,{workflow,policy})
  const artifactVerification=await verifyStageArtifacts(projectRoot,task,currentStageOf(task.journal,task.scope)),state=deriveTask({...task,artifactVerification})
  const observed=await readStatusFacts(projectRoot,task,state,artifactVerification)
  const execution=executionContractOf(task)
  if(!observed.intake.confirmed)execution.contractReady=false
  const gate=state.gate&&execution.contractReady?state.gate:gateCheck({...task,stageId:state.stage,intent:authorizedEffectiveIntent(task),artifactVerification,executionFloor:execution.executionFloor,contractReady:execution.contractReady,allReports:task.reports})
  return {...observed,passed:gate.passed,preHumanReady:gate.preHumanReady,seal:gate.seal,...(gate.seal?{acceptanceReports:acceptanceReportFacts(task,gate.seal)}:{}),failures:gate.failures,transition:gate.transition,
    blockers:[...observed.blockers,...gate.blockers.map(readBlocker)].filter((b,i,all)=>all.findIndex(x=>sameValue(x,b))===i)}
}
// gate 的恢复文字就是条件；仅投影阻碍与原证据，不解释中文消息或合成写指令。
function readBlocker(blocker){return {...blocker}}

function archiveRelativePath(value) {
  if (typeof value !== "string" || value.trim() !== value) return null
  return normalizeProjectPath(value)
}

// 只在确认归档父目录属于项目后才读取或写入，防止复用已存在的符号链接逃逸。
async function archiveParentWithinProject(projectRoot, parent) {
  const root = await realpath(projectRoot)
  let realParent
  try { realParent = await realpath(parent) } catch (error) { if (error.code === "ENOENT") return null; throw error }
  const rel = path.relative(root, realParent)
  if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw fail("ARCHIVE_PATH_ESCAPE", "归档目录不在项目内，不能读取、写入或清理原任务。")
  return realParent
}

// 只有每份报告版本都能唯一关联有序的 journal 事件，才能确定哪个版本较新。
function requireArchiveReportOrder(task, reports, label) {
  const anchors = reports.map((report) => {
    const matches = []
    task.journal.forEach((event, index) => {
      if (["report-accepted", "report-committed"].includes(event.type) && event.detail?.reportId === report.reportId && (event.detail.ver ?? 1) === (report.ver ?? 1)) matches.push({ event, index })
    })
    if (matches.length !== 1 || !Number.isSafeInteger(matches[0].event.seq) || matches[0].event.seq < 1) throw fail("ARCHIVE_ORDER_UNVERIFIED", label + " 的有效报告缺少唯一可核实提交序；未发布归档或清理任务。")
    return { seq: matches[0].event.seq, index: matches[0].index }
  }).sort((a, b) => a.index - b.index)
  if (anchors.some((anchor, index) => index > 0 && anchor.seq <= anchors[index - 1].seq)) throw fail("ARCHIVE_ORDER_UNVERIFIED", label + " 的报告提交序重复或与日志顺序不一致；未发布归档或清理任务。")
}

// 归档会清理不可变快照，必须先证明派生索引与各阶段、各包最新有效报告的完整清单一致。
function assertArchiveBaselines(task) {
  const malformedEvent = task.journal.find((event) => ["report-committed", "report-accepted"].includes(event.type) && (typeof event.detail?.reportId !== "string" || !event.detail.reportId))
  if (malformedEvent) throw fail("STATE_CORRUPT", "报告提交事件缺少身份，无法证明归档清单完整；保留任务并先核对报告事实。")
  const excluded = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
  const groupedReports = new Map()
  for (const report of task.reports) {
    if (report.role !== "owner" || report.kind !== "deliver" || report.payload?.outcome !== "delivered" || (report.dispatchKey != null && excluded.has(report.dispatchKey))) continue
    const key = String(report.stage ?? "") + "\0" + String(report.package ?? null)
    const candidates = groupedReports.get(key) ?? []
    candidates.push(report)
    groupedReports.set(key, candidates)
  }
  // 先核验组内所有候选，否则缺序的新报告可能在基线投影时就被误丢弃。
  for (const [key, candidates] of groupedReports) if (candidates.length > 1) requireArchiveReportOrder(task, candidates, "阶段包 " + key.replace("\0", "/"))
  const baselines = deliverBaselines({ journal: task.journal, reports: task.reports, groupedByStage: true })
  const byGroup = new Map()
  for (const item of task.artifacts.items) {
    const key = String(item?.stage ?? "") + "\0" + String(item?.package ?? null)
    const items = byGroup.get(key) ?? []
    items.push(item)
    byGroup.set(key, items)
  }
  for (const [key, base] of baselines) {
    const report = base.report
    const paths = report.payload?.paths
    if (typeof report.stage !== "string" || !Array.isArray(paths) || paths.some((rel) => typeof rel !== "string") || new Set(paths).size !== paths.length) throw fail("STATE_CORRUPT", "有效报告 " + report.reportId + " 缺少可核验的完整清单，不能归档。")
    const indexed = byGroup.get(key) ?? []
    if (indexed.length !== paths.length || indexed.some((item) => item.reportRef !== report.reportId || !paths.includes(item.path)) || paths.some((rel) => indexed.filter((item) => item.path === rel).length !== 1)) throw fail("STATE_CORRUPT", "有效报告 " + report.reportId + " 与产物索引清单不一致；保留任务并先核对或恢复索引。")
    if (Array.isArray(report.files)) {
      if (report.files.length !== paths.length || report.files.some((f) => !paths.includes(f.path)) || new Set(report.files.map((f) => f.path)).size !== paths.length) throw fail("STATE_CORRUPT", "有效报告 " + report.reportId + " 的路径与文件摘要清单不一致。")
      for (const file of report.files) {
        const item = indexed.find((entry) => entry.path === file.path)
        if (!item || item.digest !== file.digest || (item.digestAlgorithm ?? null) !== (file.digestAlgorithm ?? null)) throw fail("STATE_CORRUPT", "产物 " + file.path + " 的索引摘要与有效报告不一致，不能归档。")
      }
    }
    byGroup.delete(key)
  }
  if (byGroup.size) throw fail("STATE_CORRUPT", "产物索引含无有效报告对应的路径；保留任务并先核对完整清单。")
  return baselines
}

// 同一路径跨阶段时，以报告版本在 journal 的唯一提交序选择，不能用重建索引的分组顺序。
function latestArchiveArtifacts(task, baselines) {
  const groups = new Map()
  for (const item of task.artifacts.items) {
    const rel = archiveRelativePath(item?.path)
    if (!rel) throw fail("ARCHIVE_PATH_INVALID", "产物路径无效，不能安全归档：" + JSON.stringify(item?.path))
    const key = String(item.stage ?? "") + "\0" + String(item.package ?? null)
    const report = baselines.get(key)?.report
    if (!report || report.reportId !== item.reportRef) throw fail("STATE_CORRUPT", "产物 " + rel + " 无匹配的有效报告，不能归档。")
    const candidates = groups.get(rel) ?? []
    candidates.push({ item, report })
    groups.set(rel, candidates)
  }
  const compare = reportOrderComparator(task.journal)
  const selected = new Map()
  for (const [rel, candidates] of groups) {
    if (candidates.length === 1) { selected.set(rel, candidates[0].item); continue }
    requireArchiveReportOrder(task, candidates.map(({ report }) => report), "路径 " + rel)
    const newest = candidates.reduce((best, candidate) => compare(candidate.report, best.report) > 0 ? candidate : best)
    selected.set(rel, newest.item)
  }
  return selected
}

function archiveForm(task) {
  const state = deriveTask(task)
  const completedEvent = task.journal.filter((e) => e.type === "task-completed").at(-1)
  return completedEvent?.detail?.form === "partial" || (state.status !== "completed" && !completedEvent) ? "partial" : (state.status === "completed" ? "completed" : "partial")
}

async function cmdArchive({ projectRoot, name, confirm = false,token }) {
  const dest = archiveRoot(projectRoot, name)
  const parent = path.dirname(dest)
  const initialDestination=await archiveDestinationState(projectRoot,dest)
  if (initialDestination.target) {
    try {
      const target = await lstat(dest)
      if (!target.isDirectory() || target.isSymbolicLink()) throw fail("ARCHIVE_PATH_ESCAPE", "归档目标不是普通目录或包含符号链接，已停止。")
      const manifestPath = path.join(dest, "manifest.json")
      const manifestStat = await lstat(manifestPath)
      if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) throw fail("STATE_CORRUPT", "归档清单不是普通文件，不能作为已完成凭据。")
      const { readStableArtifactBytes } = await import("./persistence/file-artifact-repository.mjs")
      let manifest
      try { manifest = JSON.parse((await readStableArtifactBytes(dest, "manifest.json")).toString("utf8")) } catch (error) {
        if (error instanceof SyntaxError) throw fail("STATE_CORRUPT", "归档清单不是有效 JSON。")
        throw error
      }
      if (await taskExists(projectRoot, name)) throw fail("ARCHIVE_INCOMPLETE", "归档与活动任务同时存在，可能是先前清理中断；两边均保留，请先核对并备份归档，人工移走旧归档后再重试，不能猜测删除任务。")
      if(confirm){
        if(manifest.previewToken!==token||!sameValue(manifest.actor,operationActor())||manifest.task!==name||!Array.isArray(manifest.files)||!sameValue(manifest.destinationIdentity,initialDestination.target))throw fail('PREVIEW_STALE','该任务已归档；凭据与归档实际提交不符。')
        for(const file of manifest.files){const bytes=await readStableArtifactBytes(dest,'artifacts/'+file.path);if(digestBytes(bytes)!==file.digest)throw fail('ARCHIVE_VERIFY_FAILED','归档材料摘要无法核验：'+file.path)}
        return {ok:true,task:name,archivedTo:path.relative(projectRoot,dest),form:manifest.form,idempotent:true,operationId:manifest.operationId,note:'原归档已提交，实际清单一致。'}
      }
      return {ok:true,task:name,archivedTo:path.relative(projectRoot,dest),form:manifest.form,status:'archived',note:'任务已归档。'}
    } catch (error) { if (error.code !== "ENOENT") throw error }
  }
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const task0 = await loadTask(projectRoot, name, { workflow, policy, repair: false })
  const inspect=async(task)=>{
    const missingCurrent=(task.artifactsDegraded??[]).filter(e=>!e.file);if(missingCurrent.length)throw fail('STATE_CORRUPT','有效产物索引缺失或损坏，不能归档。')
    const baselines=assertArchiveBaselines(task),latest=latestArchiveArtifacts(task,baselines),form=archiveForm(task),registry=await readRegistry(task),writerSafety=writerSafetyOf(task,registry),inflight=inflightBatch(task)?.open??[],paused=await restorePause(task)
    try{await lstat(dest);throw fail('ARCHIVE_INCOMPLETE','目标归档目录已存在，保留两边。')}catch(error){if(error.code!=='ENOENT')throw error}
    const files=[...latest.values()].map(f=>{const report=[...baselines.values()].map(b=>b.report).find(r=>r.reportId===f.reportRef&&r.files?.some(x=>x.path===f.path&&x.digest===f.digest));return {path:f.path,kind:f.kind,digest:f.digest,reportId:f.reportRef,ver:report?.ver??1}})
    // 预览只从可核快照形成实际保留清单；坏快照不提供可确认凭据。
    for(const item of latest.values())await readSnapshotBytes(task.root,item.snapshotRef??('snapshots/'+item.digest+'.json'),item.digest,item.digestAlgorithm)
    const claim={name,form,files},target=stageResource(task,'task',['archive',name]),operation={kind:'archive',actor:lead(task),target,scope:{form}},authority=describeAuthority(task,operation),destination=path.relative(projectRoot,dest),kept=['有效产物副本','精简 manifest（含评审摘要）','decisions.json','journal-summary.jsonl'],cleaned=['活动 reports/','snapshots/','agents.json 映射','运行状态；原任务 restore 历史不可再用'],guards={authority,writerSafety,registryCorrupt:registry.corrupt,inflight:inflight.map(d=>d.key),paused}
    const destinationState=await archiveDestinationState(projectRoot,dest)
    if(destinationState.target)throw fail("ARCHIVE_INCOMPLETE","归档目标已存在，保留原任务。")
    const impact={claim,destination,destinationState,kept,cleaned},lease=previewLease(task,"archive",destination,impact,guards)
    return {baselines,latest,claim,files,form,authority,operation,writerSafety,inflight,paused,registry,lease,kept,cleaned,destinationState}
  }
  if(!confirm){
    const p=await inspect(task0),blockers=[...(p.paused?[p.paused]:[]),...(p.inflight.length||p.writerSafety.required||p.registry.corrupt?[{code:'WRITER_SAFETY_UNKNOWN',message:'归档前须结清在途并核实旧写者。'}]:[])]
    return {ok:false,task:name,code:'ARCHIVE_CONFIRM_REQUIRED',form:p.form,archivedTo:path.relative(projectRoot,dest),files:p.files,kept:p.kept,cleaned:p.cleaned,authority:p.authority,previewToken:previewToken(p.lease),blockers,message:'归档将保留所列材料的可信副本并清除活动恢复历史；工程文件不删。尚未执行。'}
  }
  return withTaskWrite(task0,async()=>{
    const task=await loadTask(projectRoot,name,{workflow,policy}),p=await inspect(task)
    let previous=task.journal.findLast(e=>e.type==='archive-authorized'&&e.detail.previewToken===token)
    if(previous){
      if(!sameValue(previous.detail.actor,operationActor())||!sameValue(previous.detail.source.claim,p.claim)||!task.journal.slice(previous.seq-1).every(e=>e.commit?.id===previous.commit.id))throw fail('PREVIEW_STALE','先前归档授权之后实际事实已变化。')
      const base={...task,journal:task.journal.slice(0,previous.commit.baseSeq)},before=await inspect(base)
      // 首次合法创建的归档父目录是该授权的一部分；后续更换身份则不能续用。
      if(!sameValue(previous.detail.destinationBefore,before.destinationState)&&!sameValue(previous.detail.destinationReady,before.destinationState))throw fail('PREVIEW_STALE','归档目标父目录已变化。')
      before.lease.impact.destinationState=previous.detail.destinationBefore
      confirmPreview(before.lease,token)
    }else confirmPreview(p.lease,token)
    const {latest,baselines,form,claim}=p
    if(p.inflight.length||p.registry.corrupt||p.writerSafety.required)throw fail('WRITER_SAFETY_UNKNOWN','归档将清除活动恢复事实；仍有在途派单或旧写者未核实。')
    const operationId=previous?.detail.operationId??newOperationId(),source=previous?.detail.source??{kind:'caller-reported',choiceRef:'archive:'+operationId,claim,submittedBy:boundActor(task)??actorRef(taskInstanceOf(task),'Lead','terminal-reported','caller-reported')}
    const auth=previous?null:authorizeConfirmedEffect(task,p.operation,source)
    const checkedBefore=await archiveDestinationState(projectRoot,dest)
    if(!sameValue(checkedBefore,p.destinationState))throw fail('PREVIEW_STALE','归档父目录在确认后变化。')
    // 逐级创建本次预览确认的缺失目录，不能走新增链接。
    let cursor=path.resolve(projectRoot);const relParent=path.relative(path.resolve(projectRoot),parent).split(path.sep)
    for(const [i,segment] of relParent.entries()){cursor=path.join(cursor,segment);if(i>=relParent.length-checkedBefore.missing.length)await mkdir(cursor);const st=await lstat(cursor);if(!st.isDirectory()||st.isSymbolicLink())throw fail('ARCHIVE_PATH_ESCAPE','归档父目录身份无法核验。')}
    const destinationReady=await archiveDestinationState(projectRoot,dest)
    if(!archiveParentMatches(checkedBefore,destinationReady)||destinationReady.target)throw fail('PREVIEW_STALE','归档目标父目录身份已变化。')
    const realParent = await archiveParentWithinProject(projectRoot, parent)
    if (!realParent) throw fail("ARCHIVE_PATH_ESCAPE", "归档目录不可验证，不能写入或清理原任务。")
    // 构建在本次独占的暂存目录；所有快照与输出均已核验后才发布，再清理原任务。
    const prefix = "." + name + ".archive-"
    const stage = await mkdtemp(path.join(realParent, prefix))
    const realStage = await realpath(stage)
    if (path.dirname(realStage) !== realParent || !path.basename(realStage).startsWith(prefix)) throw fail("ARCHIVE_PATH_ESCAPE", "归档暂存目录不在预期位置，已停止操作。")
    const stageStat=await lstat(realStage,{bigint:true}),stageIdentity={dev:String(stageStat.dev),ino:String(stageStat.ino)},activeRootStat=await lstat(task.root,{bigint:true})
    let published = false
    try {
      const artifactRoot = path.join(realStage, "artifacts")
      await mkdir(artifactRoot)
      const { readStableArtifactBytes } = await import("./persistence/file-artifact-repository.mjs")
      for (const [rel, item] of latest) {
        if (typeof item.digest !== "string" || !/^[a-f0-9]{64}$/.test(item.digest)) throw fail("STATE_CORRUPT", "产物 " + rel + " 缺少可验证摘要，不能归档。")
        const expectedRef = "snapshots/" + item.digest + ".json"
        const snapshotRef = item.snapshotRef ?? expectedRef
        if (snapshotRef !== expectedRef) throw fail("STATE_CORRUPT", "产物 " + rel + " 的快照引用不合法，不能归档。")
        const bytes = await readSnapshotBytes(task.root, snapshotRef, item.digest, item.digestAlgorithm ?? null)
        const target = path.resolve(artifactRoot, rel)
        const relativeTarget = path.relative(artifactRoot, target)
        if (!relativeTarget || relativeTarget === ".." || relativeTarget.startsWith(".." + path.sep) || path.isAbsolute(relativeTarget)) throw fail("ARCHIVE_PATH_ESCAPE", "产物 " + rel + " 超出归档范围。")
        try { await mkdir(path.dirname(target), { recursive: true }) } catch (error) {
          if (error.code === "EEXIST" || error.code === "ENOTDIR") throw fail("ARCHIVE_PATH_CONFLICT", "产物路径存在文件与目录冲突：" + rel)
          throw error
        }
        let exists = false
        try { await lstat(target); exists = true } catch (error) { if (error.code !== "ENOENT") throw error }
        if (exists) throw fail("ARCHIVE_PATH_CONFLICT", "归档产物路径发生冲突，未覆盖：" + rel)
        await atomicWrite(target, bytes)
        const archivedBytes = await readStableArtifactBytes(realStage, path.join("artifacts", rel))
        if (!archivedBytes.equals(bytes)) throw fail("ARCHIVE_VERIFY_FAILED", "归档产物写入后字节不一致，未清理原任务：" + rel)
      }
      if(!previous)await commitRecipe(task,[{type:'archive-authorized',detail:{source,authorizedEffects:auth.requested,material:[...baselines.values()].map(b=>reportEvidence(task,b.report)),operationId,previewToken:token,actor:operationActor(),destinationBefore:p.destinationState,destinationReady}},...keyUseEvents(auth,source.choiceRef)],{operationId})
      const stagePassed = task.journal.filter((e) => e.type === "stage-advanced" || e.type === "task-completed").map((e) => e.type === "task-completed" ? String(e.detail.stage) + "(终)" : e.detail.to)
      const reviews = task.reports.filter((r) => r.kind === "review").map((r) => ({ role: r.role, round: r.round, recommendation: r.payload.recommendation, findings: (r.payload.findings ?? []).length, verdict: r.payload.verdict?.outcome ?? null, summary: r.payload.summary }))
      await atomicJson(path.join(realStage, "decisions.json"), { items: task.decisions })
      await atomicWrite(path.join(realStage, "journal-summary.jsonl"), task.journal.filter((e) => ["task-opened", "stage-advanced", "decision-issued", "decided", "task-completed", "archive-authorized", "seal-issued", "seal-revoked", "grant-issued", "grant-derived", "key-used", "key-revoked"].includes(e.type)).map((e) => JSON.stringify(e)).join("\n") + "\n")
      await atomicJson(path.join(realStage, "manifest.json"), { task: name, protocol: PROTOCOL, taskInstance: taskInstanceOf(task), archiveAuthorization:source,previewToken:token,operationId,actor:operationActor(),files:p.files,destinationIdentity:stageIdentity, objective: authorizedEffectiveIntent(task).objective, constraints: authorizedEffectiveIntent(task).constraints, ...(newSemantics(task.intent) ? { semanticsVersion: 1, waivers: authorizedEffectiveIntent(task).waivers, acceptance: authorizedEffectiveIntent(task).acceptance, exclusions: authorizedEffectiveIntent(task).exclusions } : {}), entry: task.scope.entry, completion: task.scope.completion, form, stagesPassed: stagePassed, reviews, createdAt: task.scope.createdAt, archivedAt: new Date().toISOString() })
      const beforePublish=await archiveDestinationState(projectRoot,dest);if(!sameValue(beforePublish,destinationReady))throw fail('PREVIEW_STALE','发布前归档目标身份变化。')
      const staged=await lstat(realStage,{bigint:true});if(String(staged.dev)!==stageIdentity.dev||String(staged.ino)!==stageIdentity.ino)throw fail('ARCHIVE_VERIFY_FAILED','暂存目录已被替换。')
      observeWriteAttempt()
      await fsPromises.rename(realStage,path.join(realParent,name))
      published = true
      observeWriteApplied()
      await syncDirectory(realParent)
      const publishedState=await archiveDestinationState(projectRoot,dest)
      if(!archiveParentMatches(destinationReady,publishedState)||!sameValue(publishedState.target,stageIdentity))throw fail('ARCHIVE_VERIFY_FAILED','发布目录不再是本次已核暂存目录，保留两边。')
      const publishedManifest=JSON.parse((await readStableArtifactBytes(dest,"manifest.json")).toString("utf8"));if(publishedManifest.operationId!==operationId||publishedManifest.previewToken!==token||!sameValue(publishedManifest.files,p.files))throw fail("ARCHIVE_VERIFY_FAILED","已发布归档清单无法验证，保留活动目录。")
      for(const file of p.files){const bytes=await readStableArtifactBytes(dest,'artifacts/'+file.path);if(digestBytes(bytes)!==file.digest)throw fail('ARCHIVE_VERIFY_FAILED','发布材料摘要不符：'+file.path)}
      await markTreeReadOnly(dest)
      const finalDestination=await archiveDestinationState(projectRoot,dest),activeFinal=await lstat(task.root,{bigint:true})
      if(!sameValue(finalDestination,publishedState)||activeFinal.dev!==activeRootStat.dev||activeFinal.ino!==activeRootStat.ino||activeFinal.isSymbolicLink())throw fail('ARCHIVE_VERIFY_FAILED','清理前活动或归档目录身份变化，保留两边。')
      if (path.resolve(task.root) !== path.resolve(taskRoot(projectRoot, name))) throw fail("ARCHIVE_PATH_ESCAPE", "任务目录身份不一致，未清理。")
      observeWriteAttempt()
      await rm(task.root, { recursive: true, force: true })
      observeWriteApplied()
      return { ok: true, task: name, archivedTo: path.relative(projectRoot, dest), form,operationId, kept: ["manifest.json", "artifacts/", "reviews(在 manifest)", "decisions.json", "journal-summary.jsonl"], cleaned: ["reports/", "snapshots/", "runtime 状态"] }
    } finally {
      if (!published) {try{const left=await lstat(realStage,{bigint:true});if(String(left.dev)===stageIdentity.dev&&String(left.ino)===stageIdentity.ino)await rm(realStage,{recursive:true,force:true})}catch(error){if(error.code!=="ENOENT")throw error}}
    }
  })
}

// plan（v3.2/§3.3）：Lead 拆包登记 + 机械验收（P2 调用内一次查完）。
// 仅验机械属性（id 唯一/可写互斥/依赖无环/完成标准在场/路径合法/模型解析）；拆分语义质量归 Lead。
// 每包在落盘前一律物化为 model:ModelRef（显式 model / tier 语法糖 / 复用 roles.owner），不再持久化 tier。
// plan 机械验收（§3.3 共用）：互斥/无环/完成标准/模型语法。返回 {reasons, ids, tagWarn}。
const PACKAGE_FIELDS = new Set(['id', 'model', 'tier', 'writable', 'done', 'dependsOn'])

function planAcceptance(items) {
  const reasons = [], issues = []
  const ids = new Set(), paths = []
  const add = (rule, field, message) => { reasons.push(message); issues.push({ flag: "--packages", path: field, rule }) }
  for (const [itemIndex, item] of items.entries()) {
    const field = "packages[" + itemIndex + "]"
    let p = item
    if (!p || typeof p !== "object" || Array.isArray(p)) { add("plan-shape", field, field + " 包定义必须是对象"); continue }
    for (const key of Object.keys(p)) if (!PACKAGE_FIELDS.has(key)) add("plan-shape", field + "." + key.slice(0, 100), field + " 含未知字段 " + shortLiteral(key) + "（只接受 " + [...PACKAGE_FIELDS].join("、") + "）")
    if (p.dependsOn !== undefined && !Array.isArray(p.dependsOn)) {
      add("plan-dependency", field + ".dependsOn", field + " 的 dependsOn 必须是包 ID 数组")
      p = { ...p, dependsOn: [] }
    }
    if (typeof p.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(p.id)) { add("plan-shape", field + ".id", field + " 包 id 不合法（小写字母/数字/连字符）"); continue }
    const label = "包 " + p.id
    if (ids.has(p.id)) add("plan-shape", field + ".id", "包 id 重复：" + p.id)
    ids.add(p.id)
    if (!Array.isArray(p.writable) || p.writable.length === 0) add("plan-writable", field + ".writable", label + " 缺 writable（[\"路径:产出物kind\"]）")
    for (const [index, w] of (Array.isArray(p.writable) ? p.writable : []).entries()) {
      const writableField = field + ".writable[" + index + "]"
      if (!validWritableSpec(w)) { add("plan-writable", writableField, label + " 的 writable 必须是有效的项目相对路径:产物类型：" + shortLiteral(w)); continue }
      const { path: rel } = parseWritableEntry(w)
      if (rel.startsWith("/") || rel.split("/").includes("..")) add("plan-writable", writableField, label + " 可写路径不合法：" + shortLiteral(rel))
      paths.push({ path: rel, comparable: comparableWritablePath(rel), pkg: p.id, field: writableField })
    }
    if (!Array.isArray(p.done) || p.done.length === 0 || !(INTAKE_VERSION===REF_VERSION?(clauseInputList(p.done)||clauseList(p.done)):p.done.every(d=>typeof d==="string"&&d.trim()))) add("plan-shape", field + ".done", label + " 缺完成标准 done（非空字符串数组）")
    if (p.model !== undefined && p.tier !== undefined) add("plan-model", field + ".model", label + " 不能同时给 model 与 tier（model 是已解析实例，tier 只是入参语法糖）")
    if (p.tier !== undefined && !TIERS.includes(p.tier)) add("plan-model", field + ".tier", label + " tier 非法（可选 junior|senior|expert；缺省复制 roles.owner）")
    if (p.model !== undefined) {
      try { normalizeModelRef(p.model, label + " 的 model") } catch (error) { add("plan-model", field + ".model", label + " 的 model 不合法：" + String(error?.message ?? error)) }
    }
  }
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
    if (writablePathsOverlap(paths[i].comparable, paths[j].comparable)) add("plan-overlap", paths[j].field, "可写范围重叠：" + paths[i].pkg + " 与 " + paths[j].pkg + " 都写 " + shortLiteral(paths[i].path) + (paths[i].path !== paths[j].path ? " 与 " + shortLiteral(paths[j].path) : "") + "（相同路径或互为祖先目录不可重复授予；兄弟前缀不冲突）")
  }
  for (const [index, p] of items.entries()) for (const d of Array.isArray(p?.dependsOn) ? p.dependsOn : []) {
    if (!ids.has(d)) add("plan-dependency", "packages[" + index + "].dependsOn", "包 " + shortLiteral(p?.id) + " 依赖不存在的包：" + shortLiteral(d))
  }
  const validItems = items.filter((p) => p && typeof p === "object" && typeof p.id === "string" && ids.has(p.id))
  const graph = new Map(validItems.map((p) => [p.id, (Array.isArray(p.dependsOn) ? p.dependsOn : []).filter((d) => ids.has(d))]))
  const visiting = new Set(), visited = new Set()
  const dfs = (id) => {
    if (visited.has(id)) return
    if (visiting.has(id)) { add("plan-dependency", "dependsOn", "依赖成环：涉及包 " + id); return }
    visiting.add(id)
    for (const d of graph.get(id) ?? []) dfs(d)
    visiting.delete(id); visited.add(id)
  }
  for (const id of graph.keys()) dfs(id)
  const longIds = validItems.filter((p) => p.id.length > 12).map((p) => p.id)
  const tagWarn = longIds.length ? "包 id 过长（" + longIds.join("、") + "，>12 字符）：子代理标签中会挤压简述空间，建议短词（如 store/intake）" : null
  return { reasons, issues, ids, tagWarn }
}

// 解析 + 机械验收（锁外快速失败入口；不含模型物化）。
function planAcceptanceItems(packagesJson) {
  let items
  try { items = JSON.parse(packagesJson) } catch { throw fail('USAGE', '--packages 不是合法 JSON 数组', { issues: [{ flag: '--packages', rule: 'json-syntax', expected: 'array' }] }) }
  if (!Array.isArray(items) || items.length === 0) {
    throw fail('USAGE', '--packages 必须是非空 JSON 数组：[{id, model?:{provider,modelName,effort?}, tier?:junior|senior|expert, writable:["路径:kind"], done:["完成标准"], dependsOn:["包id"]}]', { issues: [{ flag: "--packages", rule: "json-shape" }] })
  }
  const { reasons, issues, tagWarn } = planAcceptance(items)
  if(INTAKE_VERSION===REF_VERSION&&items.some(p=>!clauseInputList(p?.done)))throw fail("USAGE","包 done 只收新文字或 ref/redeclare 引用。")
  if (reasons.length) {
    throw fail("PLAN_REJECTED", "包定义未通过机械验收：\n- " + [...new Set(reasons)].join("\n- "), { reasons: [...new Set(reasons)], issues })
  }
  return { items, tagWarn }
}

// plan 模型物化（锁内）：显式 model 直接采用；tier 从调用快照解析；都不给复制 roles.owner。
async function materializePlan({ task, workflow, policy, items }) {
  const rolesInfo = await ensureRolesInitialized({ task, workflow, policy })
  const resolvedTiers = await resolveTiers()
  const planned = []
  for (const p of items) {
    let modelRef = null
    let from = null
    if (p.model !== undefined) {
      modelRef = normalizeModelRef(p.model, '包 ' + p.id + ' 的 model')
      from = 'explicit'
    } else if (p.tier !== undefined) {
      const hint = computeModelHint(resolvedTiers.tiers[p.tier], [])
      modelRef = hint ? modelRefFromHint(hint) : null
      from = 'tier'
      if (!modelRef) throw fail('PLAN_MODEL_UNRESOLVED', '包 ' + p.id + ' 的 tier=' + p.tier + ' 在当前调用快照无法解析（tier 未配置或候选池为空）：补齐 team-work-dsh.tiers（tw models 查看）后重试，或直接给 model')
    } else {
      if (!rolesInfo.roles.owner) throw fail('PLAN_MODEL_UNRESOLVED', '包 ' + p.id + ' 未给 model/tier，且 agents.json.roles.owner 缺失：先 tw roles --resolve 初始化角色模型，或每包显式给 model')
      modelRef = normalizeModelRef(rolesInfo.roles.owner, 'roles.owner')
      from = 'roles.owner'
    }
    const { tier: _legacyTier, ...rest } = p
    planned.push({ ...rest, model: modelRef, modelSource: from })
  }
  return planned.map(({ modelSource: _source, ...pkg }) => normalizePackageDefinition(pkg))
}

// 解析 + 验收 + 物化（resolve-blocked 的候选计划与常规 plan 共用；调用方需在锁内传 task）。
async function validatePlanItems({ task, workflow, policy, packagesJson,internal=false }) {
  let items
  try { items = JSON.parse(packagesJson) } catch { throw fail('USAGE', '--packages 不是合法 JSON 数组', { issues: [{ flag: '--packages', rule: 'json-syntax', expected: 'array' }] }) }
  if (!Array.isArray(items) || items.length === 0) {
    throw fail('USAGE', '--packages 必须是非空 JSON 数组：[{id, model?:{provider,modelName,effort?}, tier?:junior|senior|expert, writable:["路径:kind"], done:["完成标准"], dependsOn:["包id"]}]', { issues: [{ flag: "--packages", rule: "json-shape" }] })
  }
  const { reasons, issues, tagWarn } = planAcceptance(items)
  if(INTAKE_VERSION===REF_VERSION&&!internal&&items.some(p=>!clauseInputList(p?.done)))throw fail("USAGE","包 done 只收新文字或 ref/redeclare 引用。")
  if (reasons.length) {
    throw fail("PLAN_REJECTED", "包定义未通过机械验收：\n- " + [...new Set(reasons)].join("\n- "), { reasons: [...new Set(reasons)], issues })
  }
  const persisted = await materializePlan({ task, workflow, policy, items })
    await assertDistinctResources(path.dirname(path.dirname(path.dirname(task.root))),persisted.flatMap(p=>parseWritableScope(p.writable).map(w=>({owner:p.id,path:w.path}))))
  return { items, persisted, tagWarn }
}

// 同一准备请求仅从原件回读声明映射，不按 done 的文字搜寻编号。
// 已生效原件必须仍是同一实例、连续资源后版和实际读取依据；只比文字/完整当前表不够。
function continuousResourceEffect(task,event,projection,binding,ids,adjusts=[]){
  const entry=stageEntrySeqOf(task.journal)
  if(!binding||binding.taskInstance!==taskInstanceOf(task)||binding.stageEntrySeq!==entry||binding.globalEpoch!==globalEpoch(task))return false
  const previous=packageLives(task.journal.slice(0,event.seq),entry),current=packageLives(task.journal,entry),resources=new Set([...ids,...binding.versions.map(r=>r.package)])
  if(![...resources].every(id=>sameValue(previous.get(id),current.get(id))))return false
  // 移出的资源两端都为空也须连续，不能把中途重建又删除的包认作原 life。
  const absent=[...resources].filter(id=>!previous.has(id))
  if(absent.length&&task.journal.some(e=>e.seq>event.seq&&e.type==='package-resources-committed'&&e.detail.delta.changes.some(c=>absent.includes(c.id))))return false
  if(!binding.versions.every(r=>{const report=projection.material.get(r.package)?.report;return sameValue(r.baseline,report?{reportId:report.reportId,ver:report.ver??1,commitSeq:report.commitSeq,packageLife:report.packageLife??null}:null)}))return false
  if(!binding.requires.every(ref=>projection.evidence.valid(ref)))return false
  const active=activeScopeChanges(task)
  return adjusts.every(c=>active.some(x=>sameValue(x.detail.change,c))&&projection.evidence.failureHeads.some(f=>sameValue(f.failureRef,c.failureRef)))
}
function continuousPackageEffect(task,event,projection){
  const d=event.detail,p=d.clausePreparation
  if(!p||p.request.stageEntrySeq!==projection.stageEntrySeq||!sameValue(task.packages??[],p.plan))return false
  if(!d.delta)return !task.journal.some(x=>x.seq>event.seq&&['packages-planned','re-planned','package-resources-committed','stage-advanced'].includes(x.type))
  return continuousResourceEffect(task,event,projection,d.resourceBinding,[...p.plan.map(r=>r.id),...d.delta.changes.map(r=>r.id)],d.scopeChanges)
}
// 恢复复用真实解除事实同批的资源后版；纯 retry 也必须核目标及所读依赖。
function continuousRecoveryEffect(task,event,request,projection){
  const d=event.detail,pkg=request.rec.package,resource=task.journal.find(e=>e.type==='package-resources-committed'&&e.commit?.id===event.commit?.id)
  if(d.stageEntrySeq!==projection.stageEntrySeq||request.plan&&!sameValue(task.packages??[],d.resultPlan))return null
  if(task.journal.some(e=>e.seq>event.seq&&e.type==='blocked-resolved'&&(e.detail.package??null)===pkg&&e.detail.stageEntrySeq===projection.stageEntrySeq))return null
  // 同一目标出现了更新的真实受阻，旧回执不再是当前恢复效果（即使该受阻之后另行解除了）。
  if(task.reports.some(r=>r.commitSeq>event.seq&&r.stageEntrySeq===projection.stageEntrySeq&&(r.package??null)===pkg&&r.role==='owner'&&r.payload?.outcome==='blocked'))return null
  const ids=[pkg,...(request.plan?d.resultPlan.map(p=>p.id):[]),...(resource?.detail.delta.changes??[]).map(c=>c.id)]
  if(!continuousResourceEffect(task,event,projection,d.resourceBinding,ids,resource?.detail.scopeChanges))return null
  const p=resource?.detail.clausePreparation??task.journal.find(e=>e.type==='decision-issued'&&e.detail.decisionId===d.decisionId)?.detail.clausePreparation
  return {event,preparation:{declared:p?.declared??{},reused:true}}
}
function preparePlanClauses(task,raw,context={kind:'plan'}){
  if(!refFormat(task.journal))return {plan:raw,preparation:null}
  const projection=stageProjection(task),request={...context,stageEntrySeq:projection.stageEntrySeq,plan:raw},current=listsOf(task.intent,task.packages)
  const candidates=task.journal.filter(e=>sameValue(e.detail?.clausePreparation?.request,request)).reverse()
  let prior,replayedEffect
  for(const e of candidates){const p=e.detail.clausePreparation
    if(e.type==='decision-issued'){
      const answer=task.journal.find(x=>x.type==='decided'&&x.detail.decisionId===e.detail.decisionId)
      if(!answer&&bindingCurrent(task,e.detail.resourceBinding,e.detail.package??null,projection)){prior=p;break}
      // 已答卡只从实际效果事件取回执；取消/作废不复活候选号。
      continue
    }
    if(e.type==='package-resources-committed'){
      if(continuousPackageEffect(task,e,projection)){prior=p;replayedEffect=e;break}
      continue
    }
    if(['packages-planned','re-planned','packages-model-materialized'].includes(e.type)&&sameValue(task.packages,p.plan)&&continuousPackageEffect(task,e,projection)){prior=p;break}
  }
  const result=prepareClauses({input:requestedLists({packages:raw}),current,seq:task.journal.length+1,reuse:prior?.values})
  const plan=applyClauseValues({packages:raw},result.values).packages
  return {plan,preparation:{request,values:result.values,declared:prior?.declared??result.declared,plan,...(prior?{reused:true}:{})},replayedEffect}
}

// 候选计划尚未生效：复用意图卡确认其完整快照，同时绑定旧计划与恢复卡。
async function cmdPlan({projectRoot,name,direction,packagesJson,resolveBlocked=null,blockedRef=null,checkScopeChanges,paths=[],writable=[],noFiles=false}){
  const {workflow,policy}=await loadDefinitions(projectRoot)
  const anonymous=paths.length||writable.length||noFiles
  if(anonymous){
    if(packagesJson!==undefined||resolveBlocked!==null||blockedRef!==null||checkScopeChanges!==undefined||noFiles&&(paths.length||writable.length))throw fail("USAGE","单 Owner 路径模式、分包及恢复模式互斥；--no-files 不与路径共用。",{issues:[{rule:"plan-shape"}]})
    const initial=await loadTask(projectRoot,name,{workflow,policy})
    return withTaskWrite(initial, async()=>{
      const task=await loadTask(projectRoot,name,{workflow,policy}),stage=currentStageOf(task.journal,task.scope),outputs=workflow.stages.find(s=>s.id===stage)?.outputs??[]
      if(paths.length&&outputs.length!==1)throw fail("DISPATCH_INPUT_REQUIRED","本阶段不能唯一推导产物类型；实际 outputs："+(outputs.join("、")||"无")+"；请用 plan --writable <路径>:<kind>。")
      if(paths.some(p=>typeof p!=="string"||normalizeProjectPath(p,{allowDirectory:true})===null))throw fail("DISPATCH_INPUT_REQUIRED","--path 需为项目内字面相对路径。")
      if(writable.some(w=>!validWritableSpec(w)))throw fail("DISPATCH_INPUT_REQUIRED","--writable 需要路径:kind，空写界使用 --no-files。")
      return prepareOwnerPlan({projectRoot,task,requested:noFiles?["none"]:[...paths.map(p=>p+":"+outputs[0]),...writable],direction})
    })
  }
  if(packagesJson===undefined&&resolveBlocked===null)throw fail("USAGE","plan 须明确 --path/--writable、--no-files、--packages 或 --resolve-blocked。",{issues:[{rule:"plan-shape"}]})
  if(resolveBlocked!==null){
    const rec=parseJsonArg(resolveBlocked,'--resolve-blocked')
    if(!recordObject(rec)||!['retry','remove'].includes(rec.action)||typeof rec.reason!=='string'||!rec.reason.trim()||typeof blockedRef!=='string')throw fail('USAGE','恢复需要 action、reason 及实际 blocked-ref。')
    const initial=await loadTask(projectRoot,name,{workflow,policy})
    return withTaskWrite(initial, async()=>{
      const task=await loadTask(projectRoot,name,{workflow,policy}),stage=currentStageOf(task.journal,task.scope),pkg=rec.package??null
      if(task.journal.some(e=>e.type==='task-completed'))throw fail('TASK_COMPLETED','已完成任务不可恢复。')
      const blocked=effectiveBlockedSetOf(task,stage).get(pkg),target={package:pkg,action:rec.action,reason:rec.reason}
      const missingTarget=()=>fail('USAGE','本包没有这个版本的有效 blocked；用 run 核对实际引用。',{issues:[{rule:'plan-recovery-ref'}]})
      if(blocked&&blocked.dispatchKey+'#v'+(blocked.ver??1)!==blockedRef)throw missingTarget()
      const before=currentConfirmedIntake(task)?.snapshot
      if(!before)throw fail('INTAKE_UNCONFIRMED','当前执行合同有未核准的修改；先解决实际义务。')
      const projection=stageProjection(task),raw=packagesJson==null?null:(await validatePlanItems({task,workflow,policy,packagesJson})).persisted
      // 先物化真正的模型/缺省依赖，再以原 blocked 版本及未编号的规范请求查原件。
      const context={kind:'recovery',rec:target,blockedRef,checkScopeChanges:checkScopeChanges??null},recoveryRequest={...context,stageEntrySeq:projection.stageEntrySeq,plan:raw}
      if(refFormat(task.journal)&&!blocked){
        const previous=task.journal.findLast(e=>e.type==='blocked-resolved'&&sameValue(e.detail.recoveryRequest,recoveryRequest)),replay=previous&&continuousRecoveryEffect(task,previous,recoveryRequest,projection)
        if(replay){
          const d=previous.detail,expanded=expandDirectionClauses(direction,before,replay.preparation)
          const related=sameValue(expanded,d.recoveryDirection)?null:packageRelatedPreparation(task,before,expanded)
          if(related)await appendEventsUnlocked(task,[related])
          return {ok:true,task:name,decisionId:d.decisionId,package:pkg,action:d.action,idempotent:true,replay:true,note:'原目标恢复已提交；不解除新的受阻、不重复消费权限。'}
        }
      }
      if(!blocked)throw missingTarget()
      let candidate=task.packages??[],clausePreparation
      if(raw){const prepared=preparePlanClauses(task,raw,context);candidate=prepared.plan;clausePreparation=prepared.preparation}
      else if(rec.action==='remove')candidate=candidate.filter(p=>p.id!==pkg)
      if(rec.action==='remove'&&(!candidate.length||candidate.some(p=>p.id===pkg))||rec.action==='retry'&&pkg!==null&&!candidate.some(p=>p.id===pkg))throw fail('USAGE','动作与实际候选成员集矛盾。')
      const delta=packageChanges(task,candidate),after={...before,packages:candidate}
      if(candidate.length)delete after.firstWritable
      if(changesPackageResources(delta))await guardPackageEdit(projectRoot,task,before,after,delta)
      const scopeChanges=checkScopeChanges===undefined?[]:proposeScopeChanges(checkScopeChanges,stageProjection(task),before,after)
      if(scopeChanges.length)after.intent={...before.intent,checkScopeChanges:[...(before.intent.checkScopeChanges??[]),...scopeChanges]}
      direction=expandDirectionClauses(direction,after,clausePreparation??{declared:{},reused:true})
      const recovery={action:rec.action,dispatchKey:blocked.dispatchKey,reportVersion:blocked.ver??1,blockedSummary:blocked.payload.summary,reason:rec.reason,delta,scopeChanges},authority=describeAuthority(task,recoveryOperation(task,pkg,recovery)),grantChanges=packageGrantPreview(task,after,delta),binding=withAuthorityBinding(task,withEvidenceReads(task,recoveryBinding(task,pkg,delta,blocked,projection,bindingInputs(task,pkg,projection))),authority)
      authority.grantChanges=grantChanges;authority.permissionClaims=permissionClaimRows(task,grantChanges)
      const open=pendingDecisionsOf(task).open,matched=open.find(c=>c.kind==='package-recovery'&&sameValue(c.detail.recovery,recovery)&&sameValue(c.detail.resourceBinding,binding)&&sameValue(c.detail.authority,authority))
      if(matched){const related=packageRelatedPreparation(task,after,direction);if(related)await appendEventsUnlocked(task,[related]);return confirmationReceipt(projectRoot,task,matched.detail)}
      const conflict=await conflictOf(projectRoot,binding,open);if(conflict)throw fail('DECISION_PENDING','本次实际资源与待决卡 '+conflict+' 冲突；先处理原卡。')
      const detail={protocol:PROTOCOL,authority,kind:'package-recovery',recoveryRequest,...(clausePreparation?{clausePreparation}:{}),decisionId:'pr-'+randomBytes(5).toString('hex'),gateId:null,stage,package:pkg,recovery,resourceBinding:binding,choices:[{n:1,label:rec.action==='retry'?'确认重试':'确认移出',grant:rec.action,desc:'同批授权所列资源完整新值、补权及仅解除目标 blocked'},{n:2,label:'取消',grant:'cancel',desc:'不提交资源更新，不解除任何 blocked'}]}
      const claim={package:pkg,action:rec.action,reason:rec.reason,blockedRef,changes:delta.changes.map(c=>({id:c.id,after:c.after})),topology:delta.topology?.after??null,scopeChanges,...(hasGrantChanges(grantChanges)?{grantChanges}:{})}
      const proposed={action:'recoverBlocked',slots:intentObligations(before,after),adjustments:scopeChanges.map(scopeChangeClaim),grants:grantChanges}
      const covered=direction&&sameValue(direction.fields.recoverBlocked,{package:pkg,action:rec.action,reason:rec.reason,blockedRef})&&proposed.slots.every(o=>matchesClaim(o,directionClaims(direction).get(o.field),after))&&matchPermissionClaims(authority.permissionClaims,direction.fields.permissionClaims)
      if(covered)return decidePackageRecoveryCard({projectRoot,task,name,pending:{...detail,decisionId:null},picked:detail.choices[0],sourceOverride:{kind:'caller-reported',quote:direction.quote,claim},direction})
      if(!authority.missing.length&&!hasGrantChanges(grantChanges))return decidePackageRecoveryCard({projectRoot,task,name,pending:detail,picked:detail.choices[0],byKeys:true,direction})
      freezeConfirmationFacts(detail,{title:'按包恢复确认',stage,target:pkg??'单 Owner',effect:recovery,resourceBinding:binding,authority})
      const related=packageRelatedPreparation(task,after,direction)
      await appendEventsUnlocked(task,[{type:'decision-issued',detail},...[related].filter(Boolean)]);return confirmationReceipt(projectRoot,task,detail)
    })
  }
  const acceptance = planAcceptanceItems(packagesJson)
  const items = acceptance.items
  const tagWarn = acceptance.tagWarn
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  return withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const confirmed=currentConfirmedIntake(task)?.snapshot
    if(!confirmed&&latestConfirmedIntake(task)?.snapshot)throw fail("INTAKE_UNCONFIRMED","现行合同有尚未确认的变更，先处理该卡；不能回到旧整表计划入口。")
    if(confirmed){
      if(task.journal.some(e=>e.type==='task-completed'))throw fail('TASK_COMPLETED','已完成任务不能改包。')
      const raw=await materializePlan({task,workflow,policy,items}),{plan:persisted,preparation:clausePreparation,replayedEffect}=preparePlanClauses(task,raw,{kind:"plan",checkScopeChanges:checkScopeChanges??null})
      return preparePackageEdit({projectRoot,task,name,persisted,before:confirmed,direction,checkScopeChanges,clausePreparation,replayedEffect})
    }
    // 未确认的首次合同整体准备；后续包变更只提交资源完整新值。
    // 重拆窗口（F6）：待决卡片或在途派发时禁止重拆（与 intent 修订同款语义）。
    // 意图确认卡是例外（§3.4.3）：拆包会改变逐包模型，允许先 plan，随后自动重签确认卡。
    const state = deriveTask(task)
    const pendingIntake = state.status === 'awaiting-user' && state.next.pending?.gateId === INTAKE_GATE
    const roundLimit = state.wave?.kind === 'round-limit' || state.next.pending?.kind === 'round-limit'
    if (newSemantics(task.intent) && state.status === "completed") throw fail("TASK_COMPLETED", "任务已完成；计划变化请另开任务。")
    const open = pendingDecisionsOf(task).open
    // B1 允许当前验收合同相关待决卡重新对齐；独立确认、换模型、恢复、刷新等仍按原规则静止。
    const contractWindow = newSemantics(task.intent) && open.length && open.every(({ kind, detail }) => kind === "intent" && !detail.recoveryAuthorization || ["human-gate", "round-limit", "technical-review", "converge", "stalemate", "rework-blocked"].includes(kind) && Number.isSafeInteger(detail.fingerprints?.executionFloor))
    if (state.status === 'awaiting-user' && !Array.isArray(state.next.produceBlocked) && !pendingIntake && !roundLimit && !contractWindow) throw fail('PLAN_REJECTED', '当前有待决用户卡片（' + (state.next.reason ?? '人工门') + '），禁止重拆；decide 后再试', { issues: [{ rule: "plan-pending" }] })
    // F3：在途判定统一走 waves.inflightBatch（与 derive/重建/提示同源；superseded 波不在在途）
    const inflight = inflightBatch({ journal: task.journal, reports: task.reports })
    if (inflight) throw fail('PLAN_REJECTED', '存在在途派发（' + inflight.open.map((d) => d.key).join('、') + '），禁止重拆；等成员交付或补派完成后再试', { issues: [{ rule: "plan-inflight" }] })
    // 模型物化（§3.3.1 共用 materializePlan）：解析失败 → PLAN_MODEL_UNRESOLVED，不落半成品包。
    const raw=await materializePlan({task,workflow,policy,items}),{plan:persisted,preparation:clausePreparation}=preparePlanClauses(task,raw,{kind:"plan",checkScopeChanges:checkScopeChanges??null})
    await assertDistinctResources(path.dirname(path.dirname(path.dirname(task.root))),persisted.flatMap(p=>parseWritableScope(p.writable).map(w=>({owner:p.id,path:w.path}))))
    const had = task.packages != null
    // —— §6.3 F-N3：同内容 plan 零写 ——锁内将完整、已物化的计划规范化比较（对象键序归一化；
    // writable/done/dependsOn 等有序数组保序，重排视为内容变化）。相同 → changed:false、不写
    // packages.json、不写 re-planned、不重签卡，也不解除任何 blocked（计划变更本身不构成恢复授权）。
    const normalizePlan = (arr) => JSON.stringify({ items: (arr ?? []).map((p) => {
      const out = {}
      for (const key of Object.keys(p ?? {}).sort()) out[key] = p[key]
      return out
    }) })
    const samePlan = had && task.packages != null && normalizePlan(task.packages) === normalizePlan(persisted)
    // 重拆也是旧坏计划的恢复入口，不能先要求原计划通过当前机械校验。
    const roles = normalizeRoleEntries((await readRegistry(task)).roles).roles
    const before = intakeSnapshot({ task, roles, packages: task.packages })
    let after = intakeSnapshot({ task, roles, packages: persisted })
    let nextIntent=task.intent
    if(checkScopeChanges!==undefined){const changes=proposeScopeChanges(checkScopeChanges,stageProjection(task),currentConfirmedIntake(task)?.snapshot,after);nextIntent={...task.intent,checkScopeChanges:[...(task.intent.checkScopeChanges??[]),...changes]};after=intakeSnapshot({task:{...task,intent:nextIntent},roles,packages:persisted})}
    await guardExecutionChange(task, before, after)
    const preparation = intentPreparation(task, before, after, expandDirectionClauses(direction,after,clausePreparation), (field) => field.startsWith("packages")||field==="intent.checkScopeChanges")
    if(nextIntent!==task.intent&&preparation)preparation.detail.intent=nextIntent
    if (samePlan) {
      if (preparation) await appendEventsUnlocked(task, [preparation])
      const authorized = await reconcilePreparedIntake(task)
      if (authorized) return { ok: true, task: name, changed: false, ...authorized }
      return { ok: true, task: name, changed: false, packages: persisted.map((p) => ({ id: p.id, model: p.model, dependsOn: p.dependsOn ?? [],done:p.done,writable:p.writable })), next: 'dispatch', ...(tagWarn ? { warnings: [tagWarn] } : {}), note: '计划与当前登记内容相同（未变更）：零写入返回，不产生 re-planned 事实，不改变任何 blocked 状态。' }
    }
    // B11：journal 单次原子提交完整计划（items 进事件）→ packages.json 视图随后重建
    await appendEventsUnlocked(task, [{ type: had ? 're-planned' : 'packages-planned', detail: { ...(clausePreparation?{clausePreparation}:{}),packages: persisted.map((p) => p.id), items: persisted, models: persisted.map((p) => ({ id: p.id, modelRef: p.model })) } }, ...[preparation].filter(Boolean)])
    await atomicJson(path.join(task.root, 'packages.json'), { items: persisted })
    task.packages = persisted
    if(nextIntent!==task.intent){task.intent=nextIntent;await atomicJson(path.join(task.root,"intent.json"),nextIntent)}
    const authorized = await reconcilePreparedIntake(task)
    if (authorized) return { ok: true, task: name, changed: true, packages: persisted.map(p=>({id:p.id,model:p.model,dependsOn:p.dependsOn??[],done:p.done,writable:p.writable})), replanned: had, ...authorized }
    // 已有确认卡时保留重签回执；旧会话冲突或其他待决卡按自己的门处理。
    const intakeIssued = task.journal.some((event) => event.type === 'decision-issued' && event.detail?.gateId === INTAKE_GATE)
    if (intakeIssued || Boolean(latestConfirmedIntake(task))) {
      const stateInfo = await intakeState(task)
      if (needsIntakeResign(task, stateInfo.fingerprint) && readyToSignIntake(task, stateInfo.roles)) {
        const details = roleDetailsForCard(task, stateInfo.roles, stateInfo.invalid)
        const card = await signIntakeApproval({ task, workflow, roles: stateInfo.roles, details, profile: profileOf(task), source: 'role-registry' })
        return { ok: true, task: name, changed: true, replanned: had, status: 'awaiting-user', next: 'decide', transition: 'await-decision', ...await confirmationReceipt(projectRoot, task, issuedDetail(task, card.decisionId)), ...(tagWarn ? { warnings: [tagWarn] } : {}), note: '包定义与逐包模型已登记，意图确认卡已按新包模型重签：确认后推进（tw-dispatch / tw dispatch-plan）' }
      }
    }
    return { ok: true, task: name, changed: true, packages: persisted.map((p) => ({ id: p.id, model: p.model, dependsOn: p.dependsOn ?? [] })), replanned: had, next: 'dispatch', ...(tagWarn ? { warnings: [tagWarn] } : {}), note: had ? '包定义已更新（下一波生效）' : '包定义已登记；推进将按波组派发（tw-dispatch / tw dispatch-plan）' }
  })
}


// tw roles（§3.2/§3.1）：任务角色模型的唯一读写入口。
// 只读：三角色 ModelRef + effort 状态 + 档位溯源 + unresolved 清单；
// 写：--set <role>=<provider>/<modelName>[@<effort>] 或 <role>=tier:<档位>[@<effort>]、--clear <role>、--resolve。
// 写后若已签发过意图确认卡 → 作废旧卡并重签；已有会话的角色给出"不可热替换模型"警告（换模型卡在推进时签发）。
function parseRoleAssignment(spec) {
  if (typeof spec !== "string" || !spec.includes("=")) throw fail("USAGE", "--set 需要 <role>=<provider>/<modelName>[@<effort>] 或 <role>=tier:<junior|senior|expert>[@<effort>]", { issues: [{ flag: "--set", rule: "roles-assignment" }] })
  const index = spec.indexOf("=")
  const role = spec.slice(0, index)
  const value = spec.slice(index + 1)
  if (!ROLE_KEYS.includes(role)) throw fail("USAGE", "未知角色 " + shortLiteral(role) + "：只允许 owner/challenger/expert", { issues: [{ rule: "roles-assignment" }] })
  if (!value.trim()) throw fail("USAGE", "角色 " + role + " 的赋值不能为空", { issues: [{ flag: "--set", rule: "roles-assignment" }] })
  if (value.startsWith("tier:")) {
    const rest = value.slice("tier:".length)
    const at = rest.lastIndexOf("@")
    const tier = at >= 0 ? rest.slice(0, at) : rest
    const effort = at >= 0 ? rest.slice(at + 1) : undefined
    if (!TIERS.includes(tier)) throw fail("USAGE", "角色 " + role + " 的档位非法：" + shortLiteral(tier) + "（junior|senior|expert）", { issues: [{ flag: "--set", rule: "roles-assignment" }] })
    if (at >= 0 && !effort.trim()) throw fail("MODEL_REF_INVALID", "角色 " + role + " 的 effort 不能为空字符串：不设置推理强度时省略 @ 部分")
    if (at >= 0 && effort.trim() === "none") throw fail("MODEL_REF_INVALID", '角色 ' + role + ' 的 effort 不能为 "none"：不设置推理强度时省略 @ 部分')
    return { role, tier, ...(at >= 0 ? { effort: effort.trim() } : {}) }
  }
  const at = value.lastIndexOf("@")
  const base = at >= 0 ? value.slice(0, at) : value
  const effort = at >= 0 ? value.slice(at + 1) : undefined
  const slash = base.indexOf("/")
  if (slash <= 0 || slash === base.length - 1) throw fail("USAGE", "角色 " + role + " 的模型写法应为 <provider>/<modelName>，例如 vendor/model（可选 @<effort>）", { issues: [{ flag: "--set", rule: "roles-assignment" }] })
  const ref = { provider: base.slice(0, slash), modelName: base.slice(slash + 1) }
  if (effort !== undefined) ref.effort = effort
  let modelRef
  try { modelRef = normalizeModelRef(ref, "角色 " + role) } catch (error) { throw fail("MODEL_REF_INVALID", String(error?.message ?? error)) }
  return { role, modelRef }
}

function equalRoleChanges(changes, before, after) {
  return [...new Set(changes.map((c) => c.role))].flatMap((role) => sameValue(before[role], after[role]) ? [] : [{ ...changes.findLast((c) => c.role === role), from: before[role], to: after[role] }])
}

async function cmdRoles({ projectRoot, name, direction, sets = [], clears = [], resolve = false }) {
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const task = await loadTask(projectRoot, name, { workflow, policy })
  const registry = await readRegistry(task)
  const parsedSets = sets.map(parseRoleAssignment)
  if (!sets.length && !clears.length && !resolve) {
    if (registry.corrupt) throw fail("ROLES_CORRUPT", "agents.json 损坏，角色模型不可读：" + registry.corrupt)
    const normalized = normalizeRoleEntries(registry.roles)
    const resolved = await resolveTiers()
    const unresolved = requiredRolesForTask(task, { useProposed: true }).filter((role) => !normalized.roles[role])
    const meta = roleMeta(task)
    return {
      ok: true, task: name, profile: profileOf(task),
      roles: normalized.roles,
      effortState: Object.fromEntries(ROLE_KEYS.map((role) => [role, normalized.roles[role] ? (normalized.roles[role].effort ? "configured" : "omitted") : "unresolved"])),
      tierProvenance: Object.fromEntries(ROLE_KEYS.map((role) => [role, meta.get(role)?.tierProvenance ?? null])),
      details: roleDetailsForCard(task, normalized.roles, normalized.invalid),
      unresolved,
      ...(normalized.invalid.length ? { warnings: normalized.invalid.map((entry) => "角色 " + (entry.role ?? "(未知)") + " 无效：" + entry.reason) } : {}),
      ...(resolved.warnings.length ? { configWarnings: resolved.warnings } : {}),
      history: task.journal.filter((event) => event.type === "role-models-changed").slice(-5).map((event) => ({ at: event.at, changes: event.detail?.changes ?? [] })),
      note: unresolved.length ? "存在本任务所需的未解析角色：补齐配置后 tw roles --resolve 重建；确认前须补齐所需角色" : "本任务所需角色模型已固化；无须执行的技术裁决角色不阻断，配置热变不自动改任务模型（要改用 tw roles --resolve）",
    }
  }
  return withTaskWrite(task, async () => {
    const locked = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const lockedRegistry = await readRegistry(locked)
    if (lockedRegistry.corrupt) throw fail("AGENTS_STATE_CORRUPT", "成员映射账本不可验证：" + lockedRegistry.corrupt + "；保留原文件和 sessionId，核对恢复后重试。")
    const normalized = normalizeRoleEntries(lockedRegistry.roles)
    const roles = { ...normalized.roles }
    const rawRoles = lockedRegistry.agents.roles
    const rawObject = recordObject(rawRoles)
    let nextRawRoles = rawObject ? { ...rawRoles } : rawRoles
    const before = intakeSnapshot({ task: locked, roles, packages: locked.packages })
    const resolvedTiers = await resolveTiers()
    const changes = []
    const warnings = []
    const state = deriveTask(locked)
    for (const entry of parsedSets) {
      let modelRef = entry.modelRef ?? null
      let tier = entry.tier ?? null
      let tierProvenance = null
      if (tier) {
        const hint = computeModelHint(resolvedTiers.tiers[tier], [])
        if (!hint) throw fail("ROLES_UNRESOLVED", "角色 " + entry.role + " 的档位 " + tier + " 在当前调用快照未解析：补齐 team-work-dsh.tiers（tw models 查看）后重试，或直接给 <provider>/<modelName>")
        modelRef = modelRefFromHint({ ...hint, ...(entry.effort ? { effort: entry.effort } : {}) })
        tierProvenance = "tw roles --set tier:" + tier + (entry.effort ? "@" + entry.effort : "")
      }
      if (!modelRef) throw fail("MODEL_REF_INVALID", "角色 " + entry.role + " 没有解析出模型实例")
      const from = roles[entry.role] ?? null
      roles[entry.role] = modelRef
      if (!recordObject(nextRawRoles)) nextRawRoles = {}
      nextRawRoles[entry.role] = modelRef
      changes.push({ role: entry.role, from, to: modelRef, ...(tier ? { tier, tierProvenance } : {}) })
    }
    for (const role of clears) {
      if (!ROLE_KEYS.includes(role)) throw fail("USAGE", "未知角色 " + shortLiteral(role) + "：只允许 owner/challenger/expert", { issues: [{ flag: "--clear", rule: "roles-assignment" }] })
      const from = roles[role] ?? null
      delete roles[role]
      if (recordObject(nextRawRoles)) delete nextRawRoles[role]
      changes.push({ role, from, to: null, cleared: true })
    }
    if (resolve) {
      const resolvedRoles = await resolveRoleModels({ task: locked, workflow, policy })
      const missing=inspectRoleReadiness(locked,{roles}).missingRoles
      for (const role of (missing.length?missing:ROLE_KEYS)) {
        const from = roles[role] ?? null
        const to = resolvedRoles.roles[role] ?? null
        if (to) roles[role] = to
        else delete roles[role]
        changes.push({ role, from, to, tier: resolvedRoles.details.find((detail) => detail.role === role)?.tier ?? null, tierProvenance: resolvedRoles.details.find((detail) => detail.role === role)?.tierProvenance ?? null, resolved: true })
      }
    }
    if (resolve) nextRawRoles = { ...roles }
    else if (!rawObject && recordObject(nextRawRoles) && Object.keys(nextRawRoles).length === 0) nextRawRoles = rawRoles
    // 已有会话的角色：提示不可热替换（换模型确认卡由下一轮 tw-dispatch 签发，避免一次动作叠两张卡）。
    for (const change of changes) {
      const session = latestSessionForRole(locked, lockedRegistry.mappings, change.role)
      if (session) warnings.push("角色 " + change.role + " 已有会话（" + session.sessionId + "）：会话模型不可热替换，下一轮续派（tw-dispatch）将出换模型确认卡")
    }
    const after = intakeSnapshot({ task: locked, roles, packages: locked.packages })
    const preparation = intentPreparation(locked, before, after, direction, (field) => changes.some((c) => field === "roles." + c.role))
    const actualChanges = equalRoleChanges(changes, before.roles, after.roles)
    const storageChanged = !sameValue(rawRoles, nextRawRoles) || resolve && !Object.hasOwn(lockedRegistry.agents, "roles")
    const repairedRoles = storageChanged && rawObject ? ROLE_KEYS.filter((role) => Object.hasOwn(rawRoles, role) && !sameValue(rawRoles[role], nextRawRoles?.[role]) && (normalized.invalid.some((entry) => entry.role === role) || sameValue(before.roles[role], after.roles[role]))) : []
    if (storageChanged && (!rawObject || normalized.invalid.some((entry) => !ROLE_KEYS.includes(entry.role) && resolve))) warnings.push("已更新 roles 原始字段；非对象或未知键的实际清理不能逐角色归因。")
    const storageReceipt = { storageChanged, repairedRoles, changes: actualChanges }
    const events = [...(actualChanges.length ? [{ type: "role-models-changed", detail: { changes: actualChanges, source: resolve ? "resolve" : "explicit" } }] : []), ...[preparation].filter(Boolean)]
    if(storageChanged)await updateAgents(locked,agents=>{agents.roles=nextRawRoles},events)
    else if(events.length)await appendEventsUnlocked(locked,events)
    const authorized = events.length ? await reconcilePreparedIntake(locked) : null
    if (authorized) return { ok: true, task: name, roles, ...storageReceipt, unresolved: requiredRolesForTask(locked, { useProposed: true }).filter((r) => !roles[r]), ...(warnings.length ? { warnings } : {}), ...authorized }
    locked.roles = roles
    const unresolved = requiredRolesForTask(locked, { useProposed: true }).filter((role) => !roles[role])
    // 写盘后重载：角色溯源（role-models-changed）与 agents.json.roles 都必须是新事实。
    const refreshed = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const intakeIssued = refreshed.journal.some((event) => event.type === "decision-issued" && event.detail?.gateId === INTAKE_GATE)
    // 多卡并存；角色变更重签意图卡，其他卡由各自决定路径锁内重核。
    const pending = pendingDecisionDetail(refreshed.journal)
    if (events.length && (intakeIssued || Boolean(latestConfirmedIntake(refreshed)))) {
      const stateInfo = await intakeState(refreshed)
      if (needsIntakeResign(refreshed, stateInfo.fingerprint) && readyToSignIntake(refreshed, stateInfo.roles)) {
        const details = roleDetailsForCard(refreshed, stateInfo.roles, stateInfo.invalid)
        const card = await signIntakeApproval({ task: refreshed, workflow, roles: stateInfo.roles, details, profile: profileOf(refreshed), source: "role-registry" })
        return { ok: true, task: name, ...storageReceipt, stage: state.stage, status: "awaiting-user", next: "decide", transition: "await-decision", ...await confirmationReceipt(projectRoot, refreshed, issuedDetail(refreshed, card.decisionId)), unresolved, ...(warnings.length ? { warnings } : {}), note: "角色模型已更新，意图确认卡已重签（确认前不派发）" }
      }
    }
    return { ok: true, task: name, roles, ...storageReceipt, unresolved, ...(warnings.length ? { warnings } : {}), ...(actualChanges.length && intakeIssued && pending ? { intakeRestaled: true } : {}), note: actualChanges.length ? "角色模型已更新；后续派发直接使用 roles（不再查配置）" + (intakeIssued && pending ? "；当前有待决卡（" + String(pending.reason ?? "待用户决定") + "），处理后的下一次推进将重签意图确认卡" : "") : storageChanged ? "角色原始字段已修复，实际有效模型不变。" : "无变化（幂等）" }
  })
}

// agent-map（v3.2/F5；定向委派第二阶段收敛为纯续派登记）：登记 dispatchKey → 平台 subagent id。
// 任务级注册表 task.root/agents.json 保存 mappings 与 roles——本命令只写 mappings；模型由 open/tw roles/plan
// 固化在 roles 与 packages，tw-dispatch 按 dispatch-plan 导出的 modelRef 创建；快照在 journal 的 dispatched 事实内。
// 续派波经 dispatch-plan 导出 expectedAgentId（同包同角色上一派发的映射）——Lead 据此 send_message 续原会话。
// 锁内共用原映射目标及资源边界；补映射只识别已报告的旧写者，不放行新派。
function mappingTargetProblem(task,current,dispatch,agent,{supplement=false}={}){
  const name=task.name,key=dispatch.detail.key,status=supplement?'reported':'active',mapped=current.mappings[key]??null
    const released = releasedKeys(task.journal, { mappings: current.mappings, corrupt: null })
    const excludedKeys = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
    const contTarget = dispatch.detail.continuation
      ? resolveContinuationTarget({ journal: task.journal, agentMaps: current.mappings, excludedKeys, releasedSessionIds: released.sessionIds }, dispatch.detail)
      : null
    const mustRebuildFresh = Boolean(dispatch.detail.rebuildsFreshSession === true || contTarget?.kind === 'session-reset' || contTarget?.kind === 'released')
    const expectedAgentId = typeof dispatch.detail.expectedAgentId === 'string' && dispatch.detail.expectedAgentId
      ? dispatch.detail.expectedAgentId : contTarget?.kind === 'found' ? contTarget.sessionId : null
    const usedByOtherKey = Object.entries(current.mappings).some(([k, v]) => k !== key && v === agent)
    if (!supplement && !mapped && dispatch.detail.role === 'owner') {
      const safety = writerSafetyOf(task, { mappings: current.mappings, corrupt: null }, dispatch.detail.writable ?? null)
      if (safety.required) {
        return { ok: false, code: 'ATTEMPT_WRITER_SAFETY_UNKNOWN', task: name, key, status, agentId: null, message: '存在未证实停写的重叠旧写者，禁止为未投递 Owner 派单登记新映射：' + safety.recovery, fix: safety.recovery }
      }
    }
    if(controlledDispatch(dispatch.detail)&&(!dispatch.detail.continuation||dispatch.detail.rebuildsFreshSession)&&dispatch.detail.deterministicTargetId!==agent)return {ok:false,code:'AGENT_MAP_CONFLICT',message:'受控首派或重建的登记必须匹配原冻结确定性目标。'}
    if (mustRebuildFresh) {
      if (controlledDispatch(dispatch.detail) && agent !== deterministicSessionId(name, key)) {
        return { ok: false, code: 'AGENT_MAP_CONFLICT', task: name, key, status, agentId: mapped, expectedFreshId: deterministicSessionId(name, key), message: '该派单要求以确定性新会话重建，拒绝映射到非目标会话 ID。', fix: '保留原状态，按确定性新会话 ID 重试或核对。' }
      }
      if (usedByOtherKey) {
        return { ok: false, code: 'AGENT_MAP_CONFLICT', task: name, key, status, agentId: mapped, message: '该派单要求新建独立会话，拒绝映射到已被其他派单使用过的旧会话 ' + agent + '。', fix: '使用全新会话 ID 后重试。' }
      }
    } else if (dispatch.detail.continuation === true && expectedAgentId && agent !== expectedAgentId) {
      if (usedByOtherKey || (controlledDispatch(dispatch.detail) && agent !== deterministicSessionId(name, key))) {
        return { ok: false, code: 'AGENT_MAP_CONFLICT', task: name, key, status, agentId: mapped, message: '普通续派的期望会话是 ' + expectedAgentId + '，拒绝映射到其他旧会话 ' + agent + '。', fix: '沿用原期望会话或走明确的重开流程。' }
      }
    }
    if(supplement&&expectedAgentId&&expectedAgentId!==agent)return {ok:false,code:'AGENT_MAP_CONFLICT',message:'实际冻结续派接收者不符。'}
    // 仅既有同角色/包的合法续用或已结旧阶段复用可沿原会话；退役补映射仍按原单严格核证。
    if(usedByOtherKey&&!released.sessionIds.has(agent)){const others=Object.entries(current.mappings).filter(([k,v])=>k!==key&&v===agent).map(([k])=>task.journal.find(e=>e.type==='dispatched'&&e.detail.key===k)?.detail);const compatible=others.every(d=>d&&d.role===dispatch.detail.role&&(d.package??null)===(dispatch.detail.package??null)&&((dispatch.detail.continuation&&expectedAgentId===agent&&d.stage===dispatch.detail.stage)||(!supplement&&!controlledDispatch(dispatch.detail)&&!controlledDispatch(d)&&d.stage!==dispatch.detail.stage&&task.journal.some(e=>e.type==='report-committed'&&e.detail.dispatchKey===d.key))));if(!compatible)return {ok:false,code:'AGENT_MAP_CONFLICT',task:name,key,status,agentId:mapped,message:'原会话已属于其他实际工作单，不能冒用作退役映射。'}}
    if (released.sessionIds.has(agent)) {
      return { ok: false, code: 'RELEASE_SESSION_IN_USE', task: name, key, status, agentId: mapped, message: '目标会话 ' + agent + ' 属于已解除停写的旧写者，拒绝将新派单映射到该旧会话。', fix: '使用全新确定性会话 ID 或核对映射。' }
    }
  return null
}

async function cmdAgentMap({ projectRoot, name, key, agent, modelHint }) {
  if (typeof key !== 'string' || !key.trim() || typeof agent !== 'string' || !agent.trim() || agent !== agent.trim()) throw fail('USAGE', 'agent-map 需要非空 --key 与准确的 --agent <平台subagentId>', { issues: [{ flag: "--agent", rule: "agent-map-input" }] })
  const { workflow, policy } = await loadDefinitions(projectRoot)
  if (modelHint !== undefined) throw fail('USAGE', 'agent-map 不接受 --model-hint；模型在 open / tw roles / tw plan 时已固化为 ModelRef', { issues: [{ rule: "legacy-flag" }] })
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  return withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const dispatch = task.journal.find((e) => e.type === 'dispatched' && e.detail?.key === key)
    if (!dispatch) throw fail('USAGE', 'key ' + key + ' 不是本任务的派单 key；从派单卡或 dispatch-plan 复制。', { issues: [{ flag: "--key", rule: "agent-map-input" }] })
    if(controlledDispatch(dispatch.detail)&&invocation()?.surface!=='dispatch')throw fail('AUTH_ACTOR_INVALID','受控原生派单映射由原私有适配器登记。')
    const status = supersededKeys(task.journal).has(key) ? 'superseded' : abortedKeys(task.journal).has(key) ? 'aborted' : task.reports.some((r) => r.dispatchKey === key) ? 'reported' : 'active'
    const file = path.join(task.root, 'agents.json')
    const registry=await readRegistry(task)
    if(registry.corrupt)return {ok:false,code:'AGENTS_STATE_CORRUPT',task:name,key,status,agentId:null,message:registry.corrupt,fix:'核对权威映射批次与可信备份；不猜测会话。'}
    const current=registry.agents
    const mapped = Object.prototype.hasOwnProperty.call(current.mappings, key) ? current.mappings[key] : null
    if (status === 'superseded') return { ok: false, code: 'DISPATCH_SUPERSEDED', task: name, key, status, agentId: mapped, message: '该派单所属波已作废，拒绝登记或覆盖映射。', fix: '保留原会话并核对旧写者状态后处理新波。' }
    if (status === 'aborted') return { ok: false, code: 'DISPATCH_ABORTED', task: name, key, status, agentId: mapped, message: '该派单已安全结清（未创建子会话），拒绝登记或覆盖映射。', fix: '重新推进以新配置开新波。' }
    if (mapped !== null && mapped !== agent) return { ok: false, code: 'AGENT_MAP_CONFLICT', task: name, key, status, agentId: mapped, message: '该 key 已登记不同的 sessionId，不能静默覆盖。', fix: '保留原映射，按宿主事实核对；不能通过换 ID 绕过冲突。' }
    if (status === 'reported') return { ok: true, task: name, key, status, agentId: mapped, agent: mapped, idempotent: true, note: '该 key 已有有效报告；不创建、投递或修改映射。' }
    const problem=mappingTargetProblem(task,current,dispatch,agent);if(problem)return problem
    if (mapped === agent) return { ok: true, task: name, key, status, agentId: mapped, agent: mapped, idempotent: true, note: '映射已登记（幂等）；仍须由宿主对账收单事实。' }
    const auth=requireAuthorized(task,{kind:"mapAgent",actor:lead(task),target:dispatch.detail.sessionResource})
    const nextRegistry={ ...current, mappings: { ...current.mappings, [key]: agent } }
    await appendEventsUnlocked(task,[{type:"registry-committed",detail:{registry:nextRegistry}},...keyUseEvents(auth,"mapping:"+key)])
    await atomicJson(file,nextRegistry)
    return { ok: true, task: name, key, status, agentId: agent, agent, idempotent: false, note: '已登记映射；仍须由宿主核验会话与本轮收单。' }
  })
}

// dispatch-plan 人读输出（§7.2 终端推进通道；§7.5.5 范围 = waves + 全部 stop 卡）：
// 默认（无 --json）输出 plan.human 人读推进指引（终端 Lead 直接照此行动）；--json 供编排工具
// 消费结构化字段，两者并存互不影响。
function stopHumanLines(stop, card, extra = {}) {
  const lines = ['任务 ' + (card?.task ?? '') + ' · 阶段 ' + (card?.stage ?? '-') + ' · 状态：' + stop]
  const nl = String.fromCharCode(10)
  if (stop === 'awaiting-user') {
    const cards = visibleDecisionCards(extra.card ? extra : { ...extra, card })
    if (!cards.length && !card?.decisionId && card?.question) lines.push('待用户决定：' + card.question)
    for (const pending of cards) {
      const frozen = decisionKind(pending) === "intent" && pending.template?.version === 1
      if (hasConfirmationFacts(pending)) lines.push((pending.stale ? "已失效的确认卡" : "结构化确认卡") + (pending.facts ? "：请核对 facts、实际 choices 及前置条件；从结构化凭证取得实际卡片标识答复。" : "：签发事实不可核验；请按阻碍说明恢复，不作肯定答复。"))
      else if (frozen) lines.push(pending.question)
      else {
        lines.push((pending.stale ? '失效卡 ' : '待决卡 ') + pending.decisionId + '：' + (pending.question ?? ''))
        for (const choice of pending.choices ?? []) lines.push('  ' + choice.n + '. ' + choice.label + (choice.desc ? '——' + choice.desc : ''))
      }
      if (pending.blockers?.length) lines.push('  阻碍：' + pending.blockers.map((blocker) => blocker.message).join('；'))
    }
    if (card?.blocked) lines.push('blocked 包：' + (Array.isArray(card.blocked) ? card.blocked.map(String).join('、') : String(card.blocked)))
    if (card?.note) lines.push(card.note)
  } else if (stop === 'wait-inflight') {
    for (const d of extra.inflight ?? []) {
      const key = d.dispatchKey ?? d.key
      lines.push('- ' + key + '（' + d.role + ' 第 ' + d.round + ' 轮' + (d.package ? ' · 包 ' + d.package : '') + '）' + (d.registered === undefined ? ' · 登记状态未知（先核对再处置）' : d.registered ? ' · 已登记（等待交付）' : d.writerSafety?.required ? ' · 写者安全未解除（禁止补派或登记；' + (d.writerSafety.recovery ?? '先核实旧写者停写') + '）' : ' · 未登记（可补派' + (d.expectedAgentId ? '；续派走 send_message ' + d.expectedAgentId : '') + '）'))
    }
    if (card?.note) lines.push(card.note)
  } else if (stop === 'blocked') {
    for (const b of card?.blockers ?? []) {
      const message = typeof b === 'string' ? b : (b.message ?? '')
      const recovery = typeof b === 'string' ? '' : (b.recovery ?? '')
      lines.push('- ' + message + (recovery ? nl + '  恢复：' + recovery : ''))
    }
    if (card?.note) lines.push(card.note)
  } else {
    // completed / archived 等终态：note/question 即全部
    if (card?.note) lines.push(card.note)
    else if (card?.question) lines.push(card.question)
  }
  return lines
}

// dispatch-plan（§1.1）：编排脚本的唯一输入。锁内追非派发转移（advance/complete/人工门卡片）
// 直到派发点或 stop；派发点注册 dispatched 事件并导出机器可读波次（prompt + tier→模型解析）。
function parseWritableScope(declared) {
  return (declared ?? []).filter((entry) => entry !== "none").map((entry) => {
    const parsed = parseWritableEntry(entry)
    return { ...parsed, path: comparableWritablePath(parsed.path) }
  })
}



async function verifyWritablePaths(projectRoot,declarations){
  // 已批准的字面范围也须适用于当前宿主；先核声明语法再核物理对象，保留首派的纠正入口。
  if((declarations??[]).some(w=>w!=='none'&&!validWritableSpec(w)))throw fail('DISPATCH_INPUT_REQUIRED','已登记写界不符合当前宿主的项目相对路径语义；重新确认真实范围。')
  const entries=parseWritableScope(declarations)
  for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++)if(writablePathsOverlap(entries[i].path,entries[j].path))throw fail("PLAN_REJECTED","写界路径重复或祖先冲突："+entries[i].path+" / "+entries[j].path)
  await assertDistinctResources(projectRoot,entries.map((w,owner)=>({owner,path:w.path})))
}

async function prepareOwnerPlan({projectRoot,task,requested,direction}) {
  const stage=currentStageOf(task.journal,task.scope),entry=task.scope.entry
  if(task.packages?.length)throw fail("PLAN_REJECTED","当前是多包计划；单 Owner 路径模式不适用。",{issues:[{rule:"plan-shape"}]})
  if(task.journal.some(e=>e.type==="task-completed"))throw fail("TASK_COMPLETED","已完成任务不可重备范围。")
  if(!validRange(requested))throw fail("DISPATCH_INPUT_REQUIRED","plan 需要合法项目相对路径及类型，或 --no-files。")
  requested=encodeRange(parseWritableScope(requested))
  await verifyWritablePaths(projectRoot,requested)
  const state=prepareOwnerScope(task,requested,direction),field=stage===entry?"firstWritable":"writableByStage."+stage
  // 独立待决卡保持静止；首次意图或真实合同修订仍沿原确认通路。
  const open=pendingDecisionsOf(task).open
  const before=(await intakeState(task)).snapshot
  const scope=stage===entry?{...task.scope,firstWritable:state.candidate}:{...task.scope,writableByStage:{...task.scope.writableByStage,[stage]:state.candidate}}
  const after=intakeSnapshot({task:{...task,scope},roles:before.roles,packages:task.packages})
  const changed=!sameValue(scope,task.scope)
  const fields=direction&&Object.fromEntries(Object.entries(direction.fields).filter(([key])=>key!=="ownerSelection"))
  const contractDirection=direction&&(Object.keys(fields).length||!Object.hasOwn(direction.fields,"ownerSelection"))?{...direction,fields}:null
  const preparation=intentPreparation(task,before,after,contractDirection,key=>key===field,field)
  if(!changed&&!state.needsSelection&&(!preparation||open.some(c=>!(c.kind==="intent"&&!c.detail.recoveryAuthorization))))return {ok:true,task:task.name,stage,changed:false,candidate:state.candidate,approved:state.upper??null,selection:requested}
  if(open.some(c=>!(c.kind==="intent"&&!c.detail.recoveryAuthorization)))throw fail("PLAN_REJECTED","存在独立待决卡，不能替换本轮实际范围。",{issues:[{rule:"plan-pending"}]})
  if(changed||state.needsSelection){
    if(inflightBatch(task))throw fail("PLAN_REJECTED","在途真实派单的写界不得替换。",{issues:[{rule:"plan-inflight"}]})
    const reg=await readRegistry(task)
    if(reg.corrupt||writerSafetyOf(task,reg,[...state.candidate,...(state.outstanding?.range??[])].filter(w=>w!=="none")).required)throw fail("WRITER_SAFETY_UNKNOWN","旧写者停写或登记尚不可核验；保留原范围。")
  }
  await guardExecutionChange(task,before,after)
  let event=preparation
  if(state.needsSelection){
    event??={type:"intent-prepared",detail:{beforeFingerprint:digestValue(before),fingerprint:digestValue(after),changes:[]}}
    const seq=task.journal.length+1,stageEntrySeq=stageEntrySeqOf(task.journal)
    const approved=state.approved,already=approved?.snapshot&&sameValue(approved.snapshot,after)
    event.detail.ownerSelection={stageEntrySeq,packageLife:packageLives(task.journal,stageEntrySeq).get(null)?.life,
      contractRef:{seq:already?approved.seq:seq,fingerprint:digestValue(after)},baseVersion:state.baseVersion,range:requested,...(state.source?{source:state.source}:{})}
  }
  if(event){if(changed)event.detail.scope=scope;await appendEventsUnlocked(task,[event]);if(changed){await atomicJson(path.join(task.root,"scope.json"),scope);task.scope=scope}}
  let authorization=await reconcilePreparedIntake(task)
  const info=ownerScopeState(task)
  // 若先前已签过整合同且候选有实质变更，按原入口重签。首派前仍只是准备回执。
  if(!authorization&&latestConfirmedIntake(task)&&!currentConfirmedIntake(task)){
    const details=await intakeState(task)
    if(readyToSignIntake(task,details.roles)){
      const card=await signIntakeApproval({task,workflow:task.workflow,roles:details.roles,details:roleDetailsForCard(task,details.roles,details.invalid)})
      authorization=await confirmationReceipt(projectRoot,task,issuedDetail(task,card.decisionId))
    }
  }
  return {ok:true,task:task.name,stage,changed:Boolean(event),candidate:state.candidate,approved:info.upper??null,selection:requested,
    ...authorization,note:"本次仅准备实际范围，不创建成员、不改变任何 blocked 或轮额。"}
}

async function cmdDispatchPlan({ projectRoot, name, json = false, managedBy = null }) {
  const { workflow, policy } = await loadDefinitions(projectRoot)
  if (!await taskExists(projectRoot, name)) {
    const archived = await archivedCard(projectRoot, name)
    if (archived) return { ok: true, task: name, stage: null, stop: "archived", waves: [], card: archived }
  }
  const early = await loadTask(projectRoot, name, { workflow, policy })
  const earlyState = deriveTask(early)
  if (earlyState.status === "completed") {
    const card = { ok: true, task: name, stage: earlyState.stage, status:"completed",note:"任务完成；本次停止。" }
    return { ok: true, task: name, stage: earlyState.stage, stop: "completed", waves: [], card }
  }
  return withTaskWrite(early, async () => {
    // 旧未决升档卡收口（§3.3.3）：删除升档审批后，历史 escalation 卡必须幂等 superseded，否则永久静止。
    const lockedTask = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const lockedRegistry = await readRegistry(lockedTask)
    if (lockedRegistry.corrupt) {
      const message = "会话登记簿不可验证，保留原文件且不创建、不补派：" + lockedRegistry.corrupt
      return { ok: false, task: name, stage: currentStageOf(lockedTask.journal, lockedTask.scope), stop: "blocked", waves: [], code: "AGENTS_STATE_CORRUPT", card: { ok: false, status: "blocked", blockers: [{ message, recovery: "核对并恢复原映射与会话归属，再重新对账；不得猜测重建。" }] } }
    }
    const settled = await settleLegacyEscalations(lockedTask)
    // E4：配置快照只服务派发计划展示（modelSettings/warnings）与旧 tier 物化，不在 stop 卡路径无条件读取；
    // 派发模型本身来自 roles/packages，不依赖本次调用快照。
    const warnings = []
    if (settled) warnings.push("已收口 " + settled + " 张历史升档审批卡（decided:superseded，升档审批机制已删除）")
    const planStop = async (stop, card, extra = {}, taskNow = lockedTask) => {
      // B9/§6.2.2：awaiting-user 时顶层携带完整待决卡列表（机器消费方不解析 card 也能拿到全部卡），
      // 与 run/derive 共用 pendingDecisionsOf 同一投影；损坏账本（同 ID 多正文）时停止并提示修复。
      let pendingList = null
      let corruptIds = null
      if (stop === "awaiting-user") {
        const dup = duplicateIssuedIds(taskNow.journal)
        if (dup.length) corruptIds = dup
        else {
          const { open } = pendingDecisionsOf({ journal: taskNow.journal })
          if (card.pendingDecisions || card.staleDecisions) pendingList = card.pendingDecisions ?? []
          else if (open.length) {const lists=await pendingCardLists(projectRoot,taskNow,card.stage,open.map(cardOf));pendingList=lists.pendingDecisions;card={...card,...lists}}
        }
      }
      const plan = { ok: true, task: name, stage: card.stage ?? null, stop, waves: [], card, ...(pendingList ? { pendingDecisions: pendingList, ...(card.needsDecisionId || pendingList.length > 1 ? { needsDecisionId: true } : {}) } : {}), ...(card.staleDecisions?.length ? { staleDecisions: card.staleDecisions } : {}), ...(corruptIds?.length ? { duplicateIssued: corruptIds, note: "决定卡账本损坏（同 ID 多正文），已停止派发：人工核对 journal 后修复或重签" } : {}), ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}), ...extra }
      return plan
    }
    for (let hop = 0; hop <= workflow.stages.length + 2; hop += 1) {
      let task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
      assertUniqueCards(task)
      const stale = staleExecutionCards(task)
      if (stale.length) {
        await appendEventsUnlocked(task, stale.map(({ detail }) => ({ type: "decided", detail: { decisionId: detail.decisionId, disposition:"superseded", reason: "实质执行合同已变化，按当前合同重审后重签。" } })))
      }
      // 锁内重读登记簿：状态不可证时保留原 ID，不自动重建或继续派发。
      const preRegistry = await readRegistry(task)
      if (preRegistry.corrupt) return planStop("blocked", { ok: false, task: name, stage: currentStageOf(task.journal, task.scope), status: "blocked", code: "AGENTS_STATE_CORRUPT", blockers: [{ message: "会话登记簿不可验证：" + preRegistry.corrupt, recovery: "保留原文件与 ID，核对恢复映射后重试。" }] })
      const pendingBefore = pendingDecisionDetail(task.journal)
      // 其他待决卡优先，不能先物化模板或以新的意图卡覆盖它。
      if (!pendingBefore || pendingBefore.gateId === INTAKE_GATE) {
        if (await ensureE2ePackages(task)) task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
      }
      // §6.2 真正推进/完成前的锁内核验：磁盘原始字节与各包有效清单摘要比对，结果经 derive → gateCheck
      const artifactVerification = await verifyStageArtifacts(projectRoot, task, currentStageOf(task.journal, task.scope))
      if (!artifactVerification.ok) warnings.push(...artifactVerification.mismatches.map((m) => "磁盘内容与登记摘要不一致：" + (m.path ?? "?") + "（" + m.reason + "）——阶段推进将被阻止；恢复条件：可信快照与覆盖确认，或实际授权刷新"))
      let state = deriveTask({ ...task, artifactVerification })
      const firstDispatch = !task.journal.some((event) => event.type === "dispatched")
      const pending = pendingDecisionDetail(task.journal)
      const standardIntake = pendingDecisionsOf(task).open.some((c) => c.kind === "intent" && !c.detail.recoveryAuthorization)
      // 静止、在途补发不重冻派单；未决意图卡可由本次精确用户方向作废并重新推导。
      // 直接登记可能切换裁决拓扑；在任何真正推进前核验并重算，不能消费旧波次。
      let preparedRoles = null
      // 真实进入了无准备的新阶段时，不签空合同；保留角色核验及已激活后继/E2E 范围。
      if(!pending&&!task.packages?.length&&state.next.kind!=="wait-inflight"&&state.wave?.role==="owner"&&!stageWritable(task.scope,task.scope.entry,state.stage)){
        const resolved=await ensureRolesInitialized({task,workflow,policy})
        if(resolved.unresolved?.length)return planStop("blocked",modelResolutionCard({task,state,error:{code:"INTAKE_ROLES_UNRESOLVED",missingRoles:resolved.unresolved,message:"当前实际角色缺模型。"}}),{},task)
        return {...planMissingCard(task,state),stop:"blocked",waves:[]}
      }
      if (standardIntake || !pending && ((protectedIntake(task.scope?.intakeVersion) && firstDispatch) || state.next.kind === "dispatch" && state.next.wave)) {
        const prepared = await prepareDispatch({ task, workflow, policy, state, projectRoot })
        if (prepared.card) return planStop(prepared.card.transition === "await-decision" ? "awaiting-user" : "blocked", prepared.card, {}, task)
        preparedRoles = prepared.roles
        state = deriveTask({ ...task, artifactVerification })
      } else if (!pending && (["dispatch", "advance", "complete"].includes(state.next.kind) || state.next.kind === "await-decision" && state.gate?.humanGate)) {
        const intake = await intakeGateCard({ task, workflow, state, projectRoot })
        if (intake) return planStop("awaiting-user", intake, {}, task)
        state = deriveTask({ ...task, artifactVerification })
      }
      // 派发链零配置反查（§3.8）：roles/packages 缺失由 runTransition 返回可恢复卡。
      const obsolete = staleExecutionCards(task)
      if (obsolete.length) {
        await appendEventsUnlocked(task, obsolete.map(({ detail }) => ({ type: "decided", detail: { decisionId: detail.decisionId, disposition:"superseded", reason: "实质执行合同已变化，按当前合同重审后重签。" } })))
        state = deriveTask({ ...task, artifactVerification })
      }
      if(state.next.kind==="prepare-plan")return {...planMissingCard(task,state),stop:"blocked",waves:[]}
      if (newSemantics(task.intent) && state.next.kind !== "wait-inflight" && !state.next.pending && !state.next.pendingDecisions?.length && !executionContractOf(task).contractReady) throw fail("INTAKE_UNCONFIRMED", "意图授权与实际计划/范围不一致；保留旧制品，经原确认入口核对后再推进。")
      const card = await runTransition({ projectRoot, name, workflow, policy, task, state, preparedRoles, managedBy })
      if (card.transition === 'dispatch') {
        const list = card.dispatches ?? (card.dispatch ? [card.dispatch] : [])
        const resolved = await resolveTiers()
        warnings.push(...resolved.warnings)
        const registry = await readRegistry(task)
        if (registry.corrupt) return planStop('blocked', { ok: false, task: name, stage: state.stage, status: 'blocked', code: 'AGENTS_STATE_CORRUPT', blockers: [{ message: '会话登记簿不可验证：' + registry.corrupt, recovery: '保留原文件与 ID，核对恢复映射后重新对账。' }] })
        const agentMaps = registry.mappings
        // F4 续派身份回溯：journal 倒序找同角色同包范围内最近一个有映射的派发 key
        // （限定细则、session-reset 边界与排除面见 resolveContinuationTarget 注释；与 wait-inflight 兜底重建共用同一实现）。
        const excludedKeys = new Set([...supersededKeys(task.journal), ...abortedKeys(task.journal)])
        const released = releasedKeys(task.journal, registry)
        const waves = list.map((d) => {
          const pkgDef = (task.packages ?? []).find((p) => p.id === d.package)
          const target = d.continuation
            ? resolveContinuationTarget({ journal: task.journal, agentMaps, excludedKeys, releasedSessionIds: released.sessionIds }, d)
            : null
          const prevKey = target?.kind === 'found' ? target.prevKey : null
          const sessionId = prevKey ? agentMaps[prevKey] : null
          const rebuildsFreshSession = Boolean(target && (target.kind === 'session-reset' || target.kind === 'released'))
          const firstRef = (sessionId ? sessionFirstModelRef(task, agentMaps, d.role, d.package ?? null, sessionId) : null)
            ?? lastDispatchModelRefFor(task, d.role, d.package ?? null)
            ?? firstDispatchModelRef(task, d.role, d.package ?? null)
          const modelStaleForSession = Boolean(sessionId && d.continuation && firstRef && d.modelRef && !modelRefsEqual(firstRef, d.modelRef))
          const writerSafety = d.role === 'owner' ? writerSafetyOf(task, registry, d.writable) : null
          const example = renderMemberActionHint({ task: name, key: d.key, role: d.role, hasWritable: Boolean(d.writable?.length), commandPrefix: twCommand() }).dispatchExample
          return {
            dispatchKey: d.key, ...(d.waveId ? { waveId: d.waveId } : {}), kind: d.kind, role: d.role, tier: d.tier, round: d.round,
            ...(d.package != null ? { package: d.package } : {}),
            continuation: Boolean(d.continuation),
            briefVersion:1,hostControlled:managedBy==="dsh-dispatch",
            ...(managedBy ? { managedBy } : {}),
            ...(d.causeDecisionId ? { causeDecisionId: d.causeDecisionId } : {}),
            ...(rebuildsFreshSession ? { rebuildsFreshSession: true } : {}),
            modelRef: d.modelRef,
            modelSource: d.modelSource ?? 'roles',
            ...(modelStaleForSession ? { modelStaleForSession: true } : {}),
            ...(target?.kind === 'found' ? { expectedAgentId: target.sessionId } : {}),
            ...(target?.kind === 'released' ? { expectedAgentIdReleased: { prevKey: target.prevKey, sessionId: target.sessionId } } : {}),
            ...(target?.kind === 'session-reset' ? { sessionReset: true } : {}),
            ...(target?.kind === 'missing' ? { expectedAgentIdMissing: true, resumeNote: '未找到可续会话映射：不得凭缺失映射推定旧会话不存在或覆盖旧 ID；请先核对宿主与登记事实，状态不确定时保持 recover。' } : {}),
            ...(d.scope ? { scope: d.scope } : {}),
            ...(pkgDef ? { dependsOn: pkgDef.dependsOn ?? [] } : {}),
            writable: d.writable ?? [],
            ...(writerSafety?.required ? { writerSafety } : {}),
            prompt: d.prompt, promptDigest: sha256(d.prompt), promptFrozen: true,
            ...(d.continuation && d.promptFull ? { promptFull: d.promptFull, promptFullDigest: sha256(d.promptFull) } : {}),
            deliver: d.role === "owner" ? "deliver" : "review",
            weight: policy.costWeights?.[d.tier] ?? null,
            dispatchExample: example,
          }
        })
        const badWave = waves.find((w) => w.writerSafety?.required)
        if (badWave) {
          return planStop('blocked', {
            ok: false, task: name, stage: card.stage, status: 'blocked',
            code: 'WRITER_SAFETY_UNKNOWN', writerSafety: badWave.writerSafety,
            blockers: [{ message: '导出时存在未证实停写的重叠旧写者（可能解除已撤销或因新活动失效），禁止提供可执行派单。', recovery: badWave.writerSafety.recovery }],
          }, { code: 'WRITER_SAFETY_UNKNOWN', writerSafety: badWave.writerSafety })
        }
        const plan = {
          ok: true, task: name, stage: card.stage, stop: null,
          waves,
          card: { status: card.status, next: card.next },
          modelSettings: { source: resolved.source, entryId: resolved.entryId, profile: resolved.profile },
          ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}),
        }
        return plan
      }

      if (card.transition === "advance") continue // stage-advanced 已写；锁内重推导下一阶段
      if (card.transition === "re-sign") continue // 旧升档卡已收口（decided:superseded）；锁内重推导
      if (card.transition === "complete") return planStop("completed", card)
      if (card.transition === "wait-inflight") {
        const blockedUnregistered = managedBy !== "dsh-dispatch" ? (card.inflight ?? []).find((it) => !it.registered && it.writerSafety?.required) : null
        if (blockedUnregistered) {
          return planStop("blocked", {
            ok: false, task: name, stage: card.stage, status: "blocked",
            code: "WRITER_SAFETY_UNKNOWN", writerSafety: blockedUnregistered.writerSafety,
            blockers: [{ message: "在途未投递 Owner 派单存在未证实停写的重叠旧写者，禁止从终端补派或登记映射。", recovery: blockedUnregistered.writerSafety.recovery }],
          }, { code: "WRITER_SAFETY_UNKNOWN", writerSafety: blockedUnregistered.writerSafety })
        }
        return planStop("wait-inflight", card, { dispatchKey: card.dispatchKey, inflight: card.inflight ?? [] })
      }
      if (card.transition === "await-authorization") return planStop("awaiting-user",card,{code:card.code,actionPlan:card.actionPlan,missingKeys:card.missingKeys,suggestedItems:card.suggestedItems},task)
      if (card.transition === "await-decision" || card.transition === "await-route") return planStop("awaiting-user", card, {}, task)
      return planStop("blocked", card, { ...(card.code ? { code: card.code } : {}), ...(card.writerSafety ? { writerSafety: card.writerSafety } : {}) })
    }
    throw fail("STATE_CORRUPT", "dispatch-plan 推进循环超界（阶段图可能成环）")
  })
}

// dispatch-abort：绑定层已持派单锁，预检失败且尚未登记时，仅取任务锁结清该 key。
async function cmdDispatchAbort({ projectRoot, name, key, code = null, reason = null }) {
  if (typeof key !== "string" || !key.trim()) throw fail("USAGE", "dispatch-abort 需要非空 --key", { issues: [{ flag: "--key", rule: "abort-input" }] })
  const cleanReason = typeof reason === "string" && reason.trim() ? reason.trim() : "创建前宿主预检失败，尚未启动子会话"
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  return withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const dispatch = task.journal.find((e) => e.type === "dispatched" && e.detail?.key === key)
    if (!dispatch) throw fail("ABORT_KEY_UNKNOWN", "key " + key + " 不是本任务的派单 key")
    if (supersededKeys(task.journal).has(key)) throw fail("DISPATCH_SUPERSEDED", "该派单所属波已作废")
    if (task.reports.some((r) => r.dispatchKey === key)) throw fail("ABORT_KEY_REPORTED", "该派单已有报告，不能结清为未启动")
    const registry = await readRegistry(task)
    if (registry.corrupt) throw fail("AGENTS_STATE_CORRUPT", "会话登记簿不可验证，保留原文件：" + registry.corrupt)
    if (registry.mappings[key]) throw fail("ABORT_KEY_MAPPED", "该派单已有会话映射，不能结清为未启动")
    if (!controlledDispatch(dispatch.detail) || dispatch.detail.continuation || dispatch.detail.causeDecisionId) {
      throw fail("ABORT_NOT_ELIGIBLE", "仅受控首派且非人工门返工允许创建前失败自动结清")
    }
    if (abortedKeys(task.journal).has(key)) return { ok: true, idempotent: true, aborted: true }
    const waveId = waveIdOf(task.journal, key)
    const auth=requireAuthorized(task,{kind:"abort",actor:lead(task),target:dispatch.detail.sessionResource})
    await appendEventsUnlocked(task, [...keyUseEvents(auth,"abort:"+key),{
      type: "dispatch-aborted", detail: { key, ...(waveId ? { waveId } : {}), ...(code ? { code } : {}), reason: cleanReason },
    }])
    return { ok: true, task: name, key, aborted: true, idempotent: false }
  })
}

// release-writer（仅 Lead）：记录已作废 Owner 的人工停写核实或显式撤销；先派单锁、后任务锁。
async function cmdReleaseWriter({ projectRoot, name, key, reason = null, method = null, quote = null, revoke = false }) {
  if (typeof key !== "string" || !key.trim()) throw fail("USAGE", "release-writer 需要非空 --key <旧派单key>", { issues: [{ flag: "--key", rule: "release-key" }] })
  if (revoke && (method !== null || quote !== null)) throw fail("USAGE", "--revoke 不能与 --method / --quote 同时使用", { issues: [{ flag: "--revoke", rule: "release-mode" }] })
  if (typeof reason !== "string" || !reason.trim()) throw fail("RELEASE_EVIDENCE_INCOMPLETE", "release-writer 需要非空 --reason <说明>", { operation: revoke ? "revoke" : "release", issues: [{ flag: "--reason", rule: "release-reason" }], missingFields: ["reason"] })
  const cleanReason = reason.trim()
  const { workflow, policy } = await loadDefinitions(projectRoot)
  const task0 = await loadTask(projectRoot, name, { workflow, policy })
  return withOwnerLock(dispatchLockPath(projectRoot, name, key), () => withTaskWrite(task0, async () => {
    const task = await loadTask(projectRoot, name, { workflow, policy, repair: true })
    const dispatch = task.journal.find((e) => e.type === "dispatched" && e.detail?.key === key)
    if (!dispatch) throw fail("RELEASE_KEY_UNKNOWN", "key " + key + " 不是本任务的派单 key")
    const d = dispatch.detail
    if (d.role !== "owner") throw fail("RELEASE_KEY_NOT_OWNER", "release-writer 仅适用于 owner 派单")
    const retired = supersededKeys(task.journal)
    if (!retired.has(key)) throw fail("RELEASE_KEY_NOT_RETIRED", "派单 " + key + " 尚未作废：先 tw retire --wave 后再核实解除")
    if (!Array.isArray(d.writable) || !normalizedComparableScope(d.writable)) {
      throw fail("RELEASE_SCOPE_UNKNOWN", "旧派单缺少或包含非法的 writable 范围声明，拒绝放行")
    }
    const registry = await readRegistry(task)
    const sessionId = registry.mappings[key] ?? d.expectedAgentId ?? (controlledDispatch(d) && (!d.continuation || d.rebuildsFreshSession) ? d.deterministicTargetId : null)
    if (registry.corrupt || typeof sessionId !== "string" || !sessionId.trim() || sessionId !== sessionId.trim()) {
      throw fail("RELEASE_SESSION_UNRESOLVED", "旧派单 " + key + " 缺少可核验的会话身份或账本损坏；保留原文件核对恢复后再试")
    }
    const relatedKeys = sessionKeysFor(task.journal, registry, sessionId, key)
    const target = resourceRef(taskInstanceOf(task), "session", ["retired-writer", sessionId], "task")
    if (revoke) {
      // 与解除投影同源：按物理行序及会话别名核对，损坏的旧 seq 不能吞掉后续撤销。
      const associated = (e) => e.detail?.sessionId === sessionId || relatedKeys.has(e.detail?.key)
      const lastRel = task.journal.findLastIndex((e) => e.type === "writer-released" && associated(e))
      const lastRev = task.journal.findLastIndex((e) => e.type === "writer-release-revoked" && associated(e))
      if (!releasedKeys(task.journal, registry).sessionIds.has(sessionId) && lastRel <= lastRev) {
        return { ok: true, task: name, key, sessionId, revoked: true, idempotent: true }
      }
      const proof = { kind: "caller-reported", choiceRef: "revoke-writer:" + digestValue({key,sessionId,reason:cleanReason}) }
      const auth = requireAuthorized(task, { kind: "revokeWriterRelease", actor: human(task), target, humanChoice: proof })
      await appendEventsUnlocked(task, [{ type: "writer-release-revoked", detail: { key, sessionId, reason: cleanReason, source: proof, authorizedEffects: auth.requested } }])
      if (releasedKeys(task.journal, registry).sessionIds.has(sessionId)) throw fail("STATE_CORRUPT", "撤销已登记，但该会话仍有有效解除；保留原日志核对，暂停受影响派发")
      return { ok: true, task: name, key, sessionId, revoked: true, idempotent: false }
    }
    const cleanMethod = method ?? "人工核实停写"
    if (typeof cleanMethod !== "string" || !cleanMethod.trim() || typeof quote !== "string" || !quote.trim()) {
      throw fail("RELEASE_EVIDENCE_INCOMPLETE", "release-writer 需要非空 --quote <用户原话>；若提供 --method，须为非空核实方式", { operation: "release", issues: [...(typeof quote !== "string" || !quote.trim() ? [{ flag: "--quote", rule: "release-quote" }] : []), ...(typeof cleanMethod !== "string" || !cleanMethod.trim() ? [{ flag: "--method", rule: "release-method" }] : [])], missingFields: [...(typeof quote !== "string" || !quote.trim() ? ["quote"] : []), ...(typeof cleanMethod !== "string" || !cleanMethod.trim() ? ["method"] : [])] })
    }
    const settled = new Set([...retired, ...abortedKeys(task.journal), ...task.reports.map((r) => r.dispatchKey)])
    const reused = task.journal.find((e) => e.type === "dispatched" && relatedKeys.has(e.detail?.key) && !settled.has(e.detail.key))
    if (reused) throw fail("RELEASE_SESSION_IN_USE", "会话 " + sessionId + " 仍被未结派单 " + reused.detail.key + " 复用；请先结束或作废该派单")
    const current = releasedKeys(task.journal, registry).byKey.get(key)
    if (current && current.sessionId === sessionId && current.method === cleanMethod.trim() && current.quote === quote.trim() && current.reason === cleanReason) {
      return { ok: true, task: name, key, sessionId, idempotent: true, callerReported: true }
    }
    const proof = { kind: "caller-reported", quote: quote.trim(), claim: { key,sessionId,scope:d.writable,method:cleanMethod.trim(),reason:cleanReason } }
    const auth=authorizeConfirmedEffect(task,{kind:"releaseWriter",actor:lead(task),target},proof)
    await appendEventsUnlocked(task, [{
      type: "writer-released", detail: { authorizedEffects: auth.requested, source: proof,
        key, waveId: waveIdOf(task.journal, key), sessionId, scope: d.writable,
        method: cleanMethod.trim(), quote: quote.trim(), reason: cleanReason, callerReported: true,
      },
    },...keyUseEvents(auth,"release:"+key+":"+task.journal.length)])
    return { ok: true, task: name, key, sessionId, idempotent: false, callerReported: true }
  }))
}

// models（§1.3）：映射解析结果展示——每档 provider/model + 来源 + 警告。无状态、不派发。
async function cmdModels({ projectRoot }) {
  const resolved = await resolveTiers()
  return {
    ok: true,
    source: resolved.source,
    entryId: resolved.entryId,
    profile: resolved.profile,
    tiers: TIERS.map((t) => ({ tier: t, ...resolved.tiers[t] })),
    ...(resolved.warnings.length ? { warnings: resolved.warnings } : {}),
    note: '只读本次调用的 DSH 插件配置快照：entryId/profile 标明配置来源；无宿主终端由调用方通过 TW_DSH_CONFIG 提供快照。',
  }
}

// ---- tw init 的用户公共规则释放（方式 A 的同步半边，见方案第二节 4）----
// 出厂模板 = 包内 team-work/rules/；目标 = 用户公共规则目录（默认 ~/.team-work/rules，测试可传 userRulesRoot）。
// 项目 .team-work/rules/ 由维护者管理，不创建、迁移或同步项目规则。
// 逐文件判定用户是否改过：
//   目标缺失 → 直接写入新版默认；
//   与出厂新版逐字相同 → 无变化（只刷新摘要记录）；
//   与"上次释放的出厂摘要"相同（记录在 .tw-init-hashes.json）= 用户没改过 → 静默更新为新版默认；
//   其余（无记录或摘要不符）= 用户可能改过 → 保留用户版本，新版默认写同目录 <stem>.default.md 旁路供对照合并。
// 摘要记录始终更新为本次出厂版本：下一版仍能区分"用户改过"与"版本升级"。
// --force 不覆盖用户改过的规则文件——规则是用户数据，force 只用于重新装载技能目录；
// 装载器忽略 *.default.md 旁路（见 rules.mjs 的 BYPASS_SUFFIXES），旁路只在用户手工合并时有用。
// 测试进程（node --test 子进程带 NODE_TEST_CONTEXT）未显式传 userRulesRoot 时跳过写入，
// 避免套件里已有的 tw init 调用把开发机主目录当副作用；需要验证释放逻辑时显式传 userRulesRoot。
const RULES_TEMPLATE_SEGMENTS = ["team-work", "rules"]
const RULES_HASH_FILE = ".tw-init-hashes.json"
const RULES_BYPASS_SUFFIXES = [".default.md", ".new.md"]

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

// 出厂模板文件清单：递归收集 *.md（跳过旁路副本），相对路径统一用 "/" 分隔。
async function listTemplateFiles(dir, prefix = "") {
  const files = []
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const relative = prefix ? prefix + "/" + entry.name : entry.name
    if (entry.isDirectory()) files.push(...await listTemplateFiles(path.join(dir, entry.name), relative))
    else if (entry.isFile() && entry.name.endsWith(".md") && !RULES_BYPASS_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) files.push(relative)
  }
  return files
}

// 用户公共规则目录：显式参数优先；缺省为 ~/.team-work/rules；测试进程未显式指定时返回 null（跳过写入）。
function userRulesRootFor(explicit) {
  if (explicit !== undefined && explicit !== null && explicit !== "") return path.resolve(explicit)
  if (process.env.NODE_TEST_CONTEXT) return null
  return path.join(os.homedir(), ".team-work", "rules")
}

async function syncUserRules({ packageRoot, userRulesRoot }) {
  const sourceRoot = path.join(packageRoot, ...RULES_TEMPLATE_SEGMENTS)
  try {
    if (!(await lstat(sourceRoot)).isDirectory()) throw new Error("出厂模板须为目录")
  } catch (error) {
    return { action: "unavailable", source: sourceRoot, note: "出厂规则模板不可用（" + (error?.code ?? error?.message) + "）；跳过用户公共规则释放，技能装载不受影响" }
  }
  if (!userRulesRoot) {
    return { action: "skipped", source: sourceRoot, note: "测试进程（NODE_TEST_CONTEXT）默认不写用户主目录；需要验证规则释放时显式传 userRulesRoot" }
  }
  try {
    const files = await listTemplateFiles(sourceRoot)
    // 旧摘要记录：缺失 = 首次释放；损坏 = 无法判断"用户改过"，按与出厂逐字比对处理（保守方向不覆盖）
    const hashFile = path.join(userRulesRoot, RULES_HASH_FILE)
    let previous = {}
    let hashState = "ok"
    try {
      const parsed = JSON.parse(await readFile(hashFile, "utf8"))
      if (parsed && typeof parsed === "object" && parsed.files && typeof parsed.files === "object" && !Array.isArray(parsed.files)) previous = parsed.files
      else hashState = "invalid"
    } catch (error) {
      hashState = error?.code === "ENOENT" ? "missing" : "invalid"
    }
    await mkdir(userRulesRoot, { recursive: true })
    const next = {}
    const changes = []
    const summary = { installed: 0, updated: 0, kept: 0, unchanged: 0 }
    for (const relative of files) {
      const source = await readFile(path.join(sourceRoot, ...relative.split("/")), "utf8")
      next[relative] = sha256(source)
      const target = path.join(userRulesRoot, ...relative.split("/"))
      let current = null
      try {
        current = await readFile(target, "utf8")
      } catch (error) {
        if (error?.code !== "ENOENT") throw new Error("读取用户规则 " + target + " 失败：" + (error?.code ?? error?.message))
      }
      if (current === null) {
        await mkdir(path.dirname(target), { recursive: true })
        await atomicWrite(target, source)
        summary.installed += 1
        changes.push({ path: relative, action: "installed" })
        continue
      }
      if (current === source) {
        summary.unchanged += 1
        continue
      }
      if (previous[relative] === sha256(current)) {
        await atomicWrite(target, source)
        summary.updated += 1
        changes.push({ path: relative, action: "updated" })
        continue
      }
      const bypass = relative.replace(/\.md$/, ".default.md")
      const bypassPath = path.join(userRulesRoot, ...bypass.split("/"))
      await mkdir(path.dirname(bypassPath), { recursive: true })
      const existingBypass = await readFile(bypassPath, "utf8").catch(() => null)
      if (existingBypass !== source) await atomicWrite(bypassPath, source)
      summary.kept += 1
      changes.push({ path: relative, action: "kept", bypass })
    }
    await atomicWrite(hashFile, JSON.stringify({ version: 1, files: next }, null, 2) + "\n")
    return {
      action: "synced",
      root: userRulesRoot,
      summary,
      ...(changes.length ? { files: changes } : {}),
      ...(hashState === "invalid" ? { warning: hashFile + " 不可读或格式不符，已按「与出厂逐字比对」处理：内容与出厂相同的文件按未改过刷新，其余保留用户版本并写旁路" } : {}),
    }
  } catch (error) {
    return { action: "unavailable", root: userRulesRoot, note: "用户公共规则释放失败：" + (error?.code ?? error?.message) + "；技能装载不受影响，修复后原样重跑 init" }
  }
}

// init：装载三技能目录与公共单文件（逐项验证/暂存/替换，保留其他内容），并释放用户公共规则模板。
// 核心流程（安装 → open → run）不需要它。
async function cmdInit({ projectRoot, force = false, userRulesRoot } = {}) {
  const root = await realpath(projectRoot)
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
  const targets = [
    ["skill", "team-work-v3", true], ["writingSkill", "clarity-writing", true],
    ["reviewSkill", "clarity-review", true], ["outputStandard", "clarity-guidance/output-standard.md", false],
  ]
  const inside = (p) => p === root || p.startsWith(root + path.sep)
  const checkedTarget = async (dest) => {
    let current = root
    for (const part of path.relative(root, dest).split(path.sep)) {
      current = path.join(current, part)
      const info = await lstat(current).catch((error) => { if (error.code === "ENOENT") return null; throw error })
      if (info && !inside(await realpath(current))) throw new Error("目标或父路径经符号链接越出项目根：" + current)
    }
  }
  const result = { ok: true }
  const validated = new Map()
  const validateFile = (file, required = false) => {
    if (!validated.has(file)) validated.set(file, (async () => {
      try {
        if (!(await lstat(file)).isFile()) throw new Error("资源须为普通文件")
        const body = await readFile(file, "utf8")
        if (!body.trim()) throw new Error("资源正文为空")
        if (required) requiredClarityText(body)
        return body
      } catch (error) { throw new Error("资源 " + file + "：" + (error?.code ?? error?.message)) }
    })())
    return validated.get(file)
  }
  const publicSource = path.join(packageRoot, "skills/clarity-guidance/output-standard.md")
  for (const [key, relative, directory] of targets) {
    const src = path.join(packageRoot, "skills", relative)
    const dest = path.join(root, ".dsh", "skills", relative)
    const installedTo = path.relative(root, dest)
    let temporary = null
    let backup = null
    let published = false
    try {
      await checkedTarget(dest)
      const existing = await lstat(dest).catch((error) => { if (error.code === "ENOENT") return null; throw error })
      if (existing && !force) {
        result[key] = { installedTo, action: "skipped", note: "保留已有目标（不按 SKILL.md 是否存在判断）；--force 仅覆盖此目标，无法据存在性确认与根包同版" }
        continue
      }
      const sourceInfo = await lstat(src)
      if (directory ? !sourceInfo.isDirectory() : !sourceInfo.isFile()) throw new Error("源类型不符合目标")
      const files = [[directory ? path.join(src, "SKILL.md") : src, directory ? "SKILL.md" : "", !directory]]
      if (key === "reviewSkill") for (const reference of ["review-rules", "standalone-records", "examples"]) files.push([path.join(src, "references", reference + ".md"), "references/" + reference + ".md", reference === "review-rules"])
      if (key === "writingSkill" || key === "reviewSkill") files.push([publicSource, null, true])
      const contents = await Promise.all(files.map(([file, , required]) => validateFile(file, required)))
      await mkdir(path.dirname(dest), { recursive: true })
      await checkedTarget(dest)
      temporary = await mkdtemp(path.join(path.dirname(dest), ".tw-init-"))
      const staged = path.join(temporary, "content")
      await fsPromises.cp(src, staged, { recursive: directory })
      for (let index = 0; index < files.length; index += 1) {
        const [file, relative] = files[index]
        const copy = relative === null ? path.join(temporary, "public-dependency.md") : directory ? path.join(staged, relative) : staged
        if (relative === null) await fsPromises.cp(file, copy)
        try {
          if (!(await lstat(copy)).isFile() || await readFile(copy, "utf8") !== contents[index]) throw new Error("暂存副本与已验证源不一致")
        } catch (error) { throw new Error("暂存资源 " + file + "：" + (error?.code ?? error?.message)) }
      }
      if (existing) {
        const previous = path.join(temporary, "previous")
        await fsPromises.rename(dest, previous)
        backup = previous
      }
      try { await fsPromises.rename(staged, dest) } catch (error) {
        if (backup) { await fsPromises.rename(backup, dest); backup = null }
        throw error
      }
      published = true
      result[key] = { installedTo, action: existing ? "overwritten" : "installed" }
    } catch (error) {
      result[key] = { installedTo: null, target: installedTo, action: "unavailable", note: "装载失败；源：" + src + "；原因：" + (error?.code ?? error?.message) + "。核对完整根包资源和目标权限后重试" }
    } finally {
      // 回滚失败时保留备份供恢复，绝不把最后有效内容当临时垃圾清理。
      if (temporary && backup && !published) {
        result[key].note += "；回滚失败，原内容备份保留在 " + backup
      } else if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {})
    }
  }
  const actions = targets.map(([key]) => result[key].action)
  result.note = "init 仅装载三个技能目录与公共规范单文件，不创建配置或任务事实；--force 仅覆盖这四个目标，其他文件保留。" +
    (actions.includes("unavailable") ? "存在部分失败，按逐项诊断恢复；不能声明完整同版。" : actions.includes("skipped") ? "含已有副本，版本混用待核；无法据存在性确认兼容。" : "四目标均来自当前根包；模型配置仍由 DSH 当前 profile 管理。")
  // 用户公共规则单独一项：失败不影响技能装载，也不并入上面的技能同版判断（两者是不同制品）。
  result.rules = await syncUserRules({ packageRoot, userRulesRoot: userRulesRootFor(userRulesRoot) })
  const rulesNote = result.rules.action === "synced"
    ? "用户公共规则已同步到 " + result.rules.root + "（新增 " + result.rules.summary.installed + "、更新 " + result.rules.summary.updated + "、保留用户修改 " + result.rules.summary.kept + "、未变 " + result.rules.summary.unchanged + "）"
    : "用户公共规则未释放（" + result.rules.action + "，见 rules 字段）"
  result.note = result.note.replace(/。$/, "；") + rulesNote + "。项目追加仅从项目根 .team-work/rules/ 读取，init 不初始化或迁移项目规则。"
  return result
}

// help（P4：CLI 即接口，--help 与拒绝输出即完整 meta）
// F-N2（§6.3）：help 由运行时按既有三层规则解析并返回 Lead 通用 README（不再依赖技能目录猜包根）；
// 具体时点规则仍由派发/决定/进展通道的 resolveLeadRules 按时点输出。
async function twInner(parsed, { projectRoot = process.cwd(), userRulesRoot, packageRoot, readdirFn, readFileFn, readStaticFn } = {}) {
  const helpOpts = { projectRoot, userRulesRoot, packageRoot, readdirFn, readFileFn, readStaticFn }
  const cmd = parsed.command
  try {
    if (parsed.kind === "error") {
      const { code, command, message, issues } = parsed
      if(["deliver","review"].includes(command)){const c=localMemberProblems(parsed);return renderFailure({code,command,message,issues:c.ordered(),effect:"not-applied"},helpOpts)}
      return renderFailure({ code, command, message, issues,effect:"not-applied" }, helpOpts)
    }
    if (parsed.kind === "help") return await getHelp(parsed.query, helpOpts)
    const { values: args, flags } = parsed
    const readOnly=isReadOnlyCommand(parsed)
    if(nativeInvocation()&&(!invocation().caller&&!readOnly||invocation().caller?.cwd&&path.resolve(invocation().caller.cwd)!==path.resolve(projectRoot)))throw fail("AUTH_ACTOR_INVALID","原生调用身份或项目根不可核验；不能降级为终端写入。")
    if(nativeInvocation()&&cmd==="dispatch-plan"&&!COMMAND_SPECS[cmd].surfaces.includes(invocation()?.surface==="dispatch"?"dispatch":"tw"))throw fail("AUTH_ACTOR_INVALID","原生 tw 仅提供 dispatch-plan 的帮助；推进须使用私有 tw-dispatch。")
    if(args.task){
      const header=await inspectTaskProtocol(projectRoot,args.task)
      if(nativeInvocation()&&!readOnly&&!header&&cmd!=="archive")throw fail("AUTH_ACTOR_INVALID","原生任务绑定不可核验。")
      if(header?.mode===PROTOCOL&&header.intakeVersion!==INTAKE_VERSION){
        if(cmd==="status"||cmd==="gate")return readFormat2History(header,args.task)
        requireWritableFormat(header.intakeVersion)
      }
      if(header?.mode===PROTOCOL&&invocation()?.caller){
        const actor=boundActor({journal:header.journal})
        const reporting=['deliver','review'].includes(cmd),original=reporting&&header.journal.find(e=>e.type==='dispatched'&&e.detail.key===args.key),late=original&&(supersededKeys(header.journal).has(args.key)||abortedKeys(header.journal).has(args.key))
        const historicalActivity=late&&mappedReportActor({journal:header.journal},original)
        if(!readOnly&&!(["deliver","review"].includes(cmd)&&(actor&&actor.role!=="Lead"||historicalActivity))&&!(cmd==="decide"&&flags.delegated&&actor)&&actor?.role!=="Lead")throw fail("AUTH_ACTOR_INVALID","当前宿主会话不能与本任务获派角色或原 Lead 对账；使用原绑定会话。纯终端开立的任务可在原终端继续由 Human 实际确认；无法证明原绑定时先核实停写，另名开任务重新授权，不代签。")
      }
      if(header?.mode==="history-only"){
        if(cmd==="status"||cmd==="gate")return readTaskHistory(projectRoot,args.task,header)
        throw fail("TASK_HISTORY_ONLY","旧任务只能查阅历史资料；先核实旧写者停写，再另开不同名称的新任务重新授权。")
      }
    }
    if(cmd==="dispatch-abort"&&invocation()?.surface!=="dispatch")throw fail("ABORT_NOT_ELIGIBLE","自动结清仅限实际受控创建前预检失败的私有派发入口。")
    const common = { projectRoot }
    const repeated = (key) => args[key] ?? []
    const direction = parseUserDirection(args["user-direction"], cmd === "decide")
    let replace
    if (Object.hasOwn(args, "replace")) {
      try {
        replace = validateReplace(JSON.parse(args.replace))
        rejectDuplicateReplaceKeys(args.replace)
      } catch (error) { if (error.code) throw error; throw fail("USAGE", "--replace 必须是有效 JSON 对象。", { issues: [{ flag: "--replace", rule: "json-syntax", expected: "object" }] }) }
    }
    const expertParams = { expertReview: args["expert-review"], expertStages: repeated("expert-stage") }
    switch (cmd) {
      case "open": return await cmdOpen({
        ...common, direction, ...expertParams, routeRequests:parseJsonArg(args["route-requests"],"--route-requests"),access:parseJsonArg(args.access,"--access"),replace, name: args.name, objective: args.objective, entry: args.entry, risk: args.risk,
        rawRequirement: args["raw-requirement"],
        gaps: repeated("gap").map((value) => parseJsonArg(value, "--gap")),
      })
      case "roles": return await cmdRoles({ ...common, direction, name: args.task, sets: repeated("set"), clears: repeated("clear"), resolve: flags.resolve === true })
      case "status": return await cmdRun({ ...common, name: args.task })
      case "decide": return await cmdDecide({ ...common, direction, name: args.task, choice: Number(args.choice), note: args.note, decisionId: args["decision-id"],delegated:flags.delegated===true })
      case "intent": return await cmdIntent({
        ...common, direction, ...expertParams, routeRequests:parseJsonArg(args["route-requests"],"--route-requests"),access:parseJsonArg(args.access,"--access"),replace, name: args.task, objective: args.objective, risk: args.risk,
        rawRequirement: args["raw-requirement"],
        gaps: repeated("add-gap").map((value) => parseJsonArg(value, "--add-gap")),
        answerGap: args["answer-gap"] ?? null,
        answer: args.answer ?? null,checkScopeChanges:parseJsonArg(args["check-scope-changes"],"--check-scope-changes"),
      })
      case "route": return await cmdRoute({ ...common, name: args.task, route: args.route, decision: args.decision, basis: args.basis,direction })
      case "restore": return await cmdRestore({ ...common, name: args.task, target: args.path, source: args.source, list: flags.list === true,confirm:flags.confirm===true,token:args["preview-token"] })
      case "refresh-artifacts": return await cmdRefreshArtifacts({ ...common, name: args.task, pkg: args.package ?? null, pathsJson: args["paths-json"] ?? null, reason: args.reason ?? null, retake:args.retake??null,evidence:parseJsonArg(args.evidence,"--evidence") })
      case "retire": return await cmdRetire({ ...common, name: args.task, wave: args.wave, reason: args.reason, direction })
      case "migrate": return await cmdMigrate({ ...common, name: args.task })
      case "gate": return await cmdGate({ ...common, name: args.task })
      case "archive": return await cmdArchive({ ...common, name: args.task, confirm: flags.confirm === true,token:args["preview-token"] })
      case "plan": return await cmdPlan({ ...common, direction, name: args.task, paths:repeated("path"),writable:repeated("writable"),noFiles:flags["no-files"]===true,packagesJson: args.packages, resolveBlocked: args["resolve-blocked"] ?? null, blockedRef: args["blocked-ref"] ?? null,checkScopeChanges:parseJsonArg(args["check-scope-changes"],"--check-scope-changes") })
      case "agent-map": return await cmdAgentMap({ ...common, name: args.task, key: args.key, agent: args.agent, modelHint: args["model-hint"] })
      case "dispatch-abort": return await cmdDispatchAbort({ ...common, name: args.task, key: args.key, code: args.code ?? null, reason: args.reason ?? null })
      case "release-writer": return await cmdReleaseWriter({ ...common, name: args.task, key: args.key, reason: args.reason ?? null, method: args.method ?? null, quote: args.quote ?? null, revoke: flags.revoke === true })
      case "dispatch-plan": return await cmdDispatchPlan({ ...common, name: args.task, json: flags.json === true, managedBy:invocation()?.surface==="dispatch"?"dsh-dispatch":null })
      case "models": return await cmdModels(common)
      case "init": return await cmdInit({ ...common, force: flags.force === true, userRulesRoot })
      case 'deliver': return await cmdDeliver({...common,name:args.task,key:args.key,...memberSubmission(parsed)})
      case 'review': return await cmdReview({...common,name:args.task,key:args.key,...memberSubmission(parsed)})
      default:
        throw fail("USAGE", "用法：tw help 查看全部命令（Lead：open/roles/plan/dispatch-plan/run 查状态/decide/intent/route/gate/models/init/restore/retire/migrate/archive；成员：deliver/review）")
    }
  } catch (error) {
    if (error.card || error.code) {
      const local=["deliver","review"].includes(cmd)&&error.code!=="INTAKE_REJECTED"&&["TASK_NOT_FOUND","AUTH_ACTOR_INVALID","TASK_NAME_INVALID"].includes(error.code)?localMemberProblems(parsed,error).ordered():undefined
      return renderFailure({ command: cmd, code: error.code, message: error.message, reasons: error.reasons, issues: local??error.issues,effect:error.effect??(error.code==="INTAKE_REJECTED"?"not-applied":undefined), operation: error.operation, ...(error.missingFields ? { missingFields: error.missingFields } : {}), ...(error.missingKeys?{missingKeys:error.missingKeys}:{}),...(error.missingRoles?{missingRoles:error.missingRoles}:{}), ...error.card }, helpOpts)
    }
    throw error
  }
}

async function markTreeReadOnly(rootDir) {
  const { chmod, readdir } = await import("node:fs/promises")
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(target)
      await chmod(target, entry.isDirectory() ? 0o555 : 0o444)
    }
  }
  await walk(rootDir)
  await chmod(rootDir, 0o555)
}

// 唯一公共出口同时覆盖 JSON 与终端人读；只读投影不参与任务事实或收单判重。
// 成员侧只有业务正文一块：规则已全部进派单卡 prompt（锁定契约 + 可 DIY 三段），不再追加第二块投影。
// Lead 侧在本出口按实际卡类反吐对应时点短规则、同源审阅短节选或结构化确认规则与固定底线。
export async function tw(argv, opts = {}) {
  return executeParsedCommand(parseCommand(argv, { allowGlobal: false }), opts)
}

// 终端已按真实选项位解析全局根，执行同一规范结果。
function isReadOnlyCommand(parsed){const {command:c,values:v={},flags:f={}}=parsed;return ['status','gate','models','migrate'].includes(c)||c==='restore'&&!f.confirm||c==='archive'&&!f.confirm||c==='roles'&&!v.set?.length&&!v.clear?.length&&!f.resolve}
export async function executeParsedCommand(parsed, opts = {}) {
  return observeOperation(async()=>{
    try{const result=await executeObserved(parsed,opts);return parsed.kind==='help'?publicJson(result):project(result,{command:parsed.command,surface:nativeInvocation()?'tw':'cli'})}
    catch(error){return project(renderFailure({command:parsed.command,code:error.code??'RUNTIME_ERROR',message:error.message,effect:invocation().operation.committed?'partial':'unknown'}),{command:parsed.command,surface:nativeInvocation()?'tw':'cli'})}
  })
}
// 受控适配器内部的冻结收单、签封资格及映射对账，不是公开命令出口。
export async function executeDispatchCommand(argv,opts){
  if(invocation()?.surface!=='dispatch'||!invocation()?.caller||path.resolve(invocation().caller.cwd)!==path.resolve(opts.projectRoot))throw fail('AUTH_ACTOR_INVALID','仅实际原生受控派发入口及原项目根可用。')
  const parsed=parseCommand(argv,{allowGlobal:false})
  return observeOperation(async()=>{
    if(parsed.kind==='command'&&parsed.command==='status'){
      const {workflow,policy}=await loadDefinitions(opts.projectRoot),task=await loadTask(opts.projectRoot,parsed.values.task,{workflow,policy})
      if(boundActor(task)?.role!=='Lead')throw fail('AUTH_ACTOR_INVALID','原 Lead 绑定不可核验。')
      return withTaskWrite(task,()=>executeObserved(parsed,opts))
    }
    if(parsed.kind==='command'&&parsed.command==='dispatch-plan'){
      const header=await inspectTaskProtocol(opts.projectRoot,parsed.values.task)
      if(header?.mode===PROTOCOL&&!header.journal[0]?.detail.creation?.leadSession){
        const result=await inspectDispatchInflight({projectRoot:opts.projectRoot,name:parsed.values.task,allowTerminal:true})
        if(result.transition!=='wait-inflight')throw fail('AUTH_ACTOR_INVALID','终端开立任务没有原生 Lead 绑定；只可核对原已发在途单。')
        return {...result,task:parsed.values.task,stop:'wait-inflight',receipt:{effect:'observed',blockers:[],exit:{kind:'WAIT_MEMBER'}}}
      }
    }
    return executeObserved(parsed,opts)
  })
}
async function executeObserved(parsed,opts){
  let result=await twInner(parsed,opts)
  if(parsed.kind!=='command'||!recordObject(result))return result
  const command=parsed.command,op=invocation().operation
  const rejected=result.ok===false||result.card?.ok===false
  const readOnly=isReadOnlyCommand(parsed)
  let effect
  if(op.effect)effect=op.effect
  else if(op.uncertain)effect=op.committed?'partial':'unknown'
  else if(op.committed)effect=rejected&&!result.issues?.some(i=>['dispatch-retired','dispatch-aborted'].includes(i.rule))?'partial':'committed'
  else if(result.idempotent||result.replay)effect='replayed'
  else if(readOnly&&!rejected||result.code==='RESTORE_CONFIRM_REQUIRED'||result.code==='ARCHIVE_CONFIRM_REQUIRED')effect='observed'
  else if(rejected)effect=result.receipt?.effect==='not-applied'?'not-applied':readOnly?'observed':'unknown'
  else if(command==='init'){
    const targets=['skill','writingSkill','reviewSkill','outputStandard'].map(k=>result[k]?.action)
    const changed=targets.some(a=>a==='installed'||a==='overwritten')||Boolean(result.rules?.summary?.installed||result.rules?.summary?.updated)
    const unavailable=targets.includes('unavailable')||result.rules?.action==='unavailable'
    effect=unavailable?(changed?'partial':'unknown'):changed?'committed':'observed'
  }
  else effect='observed'
  result=attachReceipt(result,{command,effect})
  if(result.ok===false)return result
  if(["status","gate"].includes(parsed.command))return result
  const card = result.card ?? result
  try {
    const cards = visibleDecisionCards(result)
    const review = cards.filter(reviewPresentationCard)
    const confirmation = cards.some((c) => isConfirmationKind(c.kind) && hasConfirmationFacts(c))
    const dispatch = result.stop === null && result.waves?.length
    const progress = parsed.command !== "run" && ["advance", "complete"].includes(card.transition)
    const kind = review.length || confirmation ? "decision" : !cards.length && dispatch ? "dispatch" : !cards.length && progress ? "progress" : null
    // 规则只附一次；人读与机器结果共享事实。
    if (!kind) return result
    const text = await presentationText({ kind, projectRoot: opts.projectRoot ?? process.cwd(), userRulesRoot: opts.userRulesRoot, packageRoot: opts.packageRoot, review: review.length > 0, confirmation })
    if (!text) return result
    result.presentation=text
    return result
  } catch (error) {
    if (error.card || error.code) return renderFailure({ command: parsed.command, code: error.code, message: error.message,effect:invocation().operation.committed?'partial':'not-applied', ...error.card }, opts)
    throw error
  }
}