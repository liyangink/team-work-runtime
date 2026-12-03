// 可信组合入口。默认离线；live 仅接受当前用户明示的唯一目标及独立裁判通道。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import * as core from './core/index.mjs'
import * as cases from './cases/index.mjs'
import * as judge from './judge/index.mjs'
import {exactTarget} from './live/auth.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../..')
const adapters = { prepareFixture: cases.prepareFixture, offlineResponse: cases.offlineResponse, judge }
const placeholder = Object.freeze({ provider: 'provider-example', model: 'model-example' })
export const pilotIds=Object.freeze(['A01','M03','A13','E02','E06','R06','R28','X07','X21'])
export function liveSelectionAllowed(group,ids,specs){return Array.isArray(ids)&&ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>specs.some(s=>s.id===id&&(group==='pilot'?pilotIds.includes(id):s.batch===group&&!pilotIds.includes(id))))}
const require = (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }) }
export function registry() {
  const specs = cases.listCases(), off = cases.listOffCases()
  const ids = Object.entries({ A: 30, M: 20, E: 15, R: 32, X: 42 }).flatMap(([prefix, n]) => Array.from({ length: n }, (_, i) => prefix + String(i + 1).padStart(2, '0')))
  assert.deepEqual(specs.map(s => s.id).sort(), ids.sort())
  assert.ok(specs.every(s => s.caseVersion === cases.CASE_VERSION && ['N', 'T'].includes(s.surface) && (s.actor === 'Lead' || s.surface === 'N') && typeof s.verifyVisibility === 'function'))
  assert.deepEqual(off.map(g => g.id), ['OFF-parse', 'OFF-open-intent', 'OFF-direct', 'OFF-plan-roles', 'OFF-native', 'OFF-decide', 'OFF-deliver-review', 'OFF-restore-refresh', 'OFF-ops', 'OFF-route'])
  assert.equal(new Set(off.flatMap(g => g.variants.map(v => v.id))).size, off.reduce((n, g) => n + g.variants.length, 0))
  const counts = { ...cases.validateRegistry(), surfaces: { N: specs.filter(s => s.surface === 'N').length, T: specs.filter(s => s.surface === 'T').length } }
  assert.deepEqual(counts, { total: 139, modes: { P: 76, C: 39, H: 24 }, sizes: { S: 97, C: 42 }, surfaces: { N: 125, T: 14 } })
  assert.ok(specs.filter(s => s.id.startsWith('E')).every(s => s.actor === 'Expert'))
  return { specs, off, counts }
}
function parseJson(text, code) { try { return JSON.parse(text) } catch { require(false, code) } }
function validateTarget(target) {
  require(target && typeof target === 'object' && !Array.isArray(target) && Object.keys(target).every(k => ['provider', 'model', 'reasoningEffort'].includes(k)), 'TARGET_INVALID')
  // 离线目标只允许普通公开引用，不接收地址、路径或认证字段。
  require(['provider', 'model'].every(k => typeof target[k] === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,255}$/.test(target[k]) && !target[k].includes('://') && !target[k].split('/').includes('..')) && (target.reasoningEffort === undefined || /^[a-zA-Z0-9_-]+$/.test(target.reasoningEffort) && target.reasoningEffort !== 'none'), 'TARGET_INVALID')
  core.targetConfig(target)
  return target
}
function validateBudget(budget) {
  const fields = ['requests', 'scriptedRequests', 'tools', 'cliCalls', 'outputBytes', 'wallMs']
  require(budget && typeof budget === 'object' && !Array.isArray(budget) && Object.keys(budget).every(k => ['perCase', 'perBatch', 'total'].includes(k)), 'BUDGET_INVALID')
  for (const limit of Object.values(budget)) require(limit && typeof limit === 'object' && !Array.isArray(limit) && Object.entries(limit).every(([k,v]) => fields.includes(k) && Number.isSafeInteger(v) && v >= 0 && (k !== 'requests' || v === 0)), 'BUDGET_INVALID')
  return budget
}
export function parseRunOptions(argv, env = process.env) {
  const { specs, off } = registry(), selectedCases = [], selectedOff = [], seen = new Set()
  const out = { mode: 'offline', target: placeholder, jobs: 2, budget: {}, full: false, checksOnly: false }
  let electron = env.BLIND_DSH_ELECTRON, hostRoot = env.BLIND_DSH_ROOT
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    require(['--help', '--list', '--checks', '--case', '--off', '--mode', '--target', '--budget', '--jobs', '--electron', '--host-root', '--report', '--live-profile', '--live-output', '--reviewer-ref'].includes(flag), 'OPTION_INVALID')
    require(!seen.has(flag) || flag === '--case' || flag === '--off', 'DUPLICATE_OPTION')
    seen.add(flag)
    if (flag === '--help' || flag === '--list' || flag === '--checks') { out[flag === '--checks' ? 'checksOnly' : flag.slice(2)] = true; continue }
    const value = argv[++i]; require(typeof value === 'string' && value.length > 0 && !value.startsWith('--'), 'OPTION_VALUE_REQUIRED')
    if (flag === '--mode') { require(['offline','live'].includes(value), 'LIVE_UNAUTHORIZED'); out.mode=value }
    if (flag === '--live-profile') out.liveAuthorization=value
    if (flag === '--live-output') { require(['pilot','A','ME','R','X'].includes(value), 'LIVE_OUTPUT_INVALID');out.liveOutput=value }
    if (flag === '--reviewer-ref') { require(/^[a-zA-Z0-9_.:-]{1,100}$/.test(value), 'OWNER_REVIEWER_INVALID');out.reviewerRef=value }
    if (flag === '--case') { require(specs.some(s => s.id === value), 'CASE_ID_INVALID'); selectedCases.push(value) }
    if (flag === '--off') { require(off.some(g => g.id === value), 'OFF_ID_INVALID'); selectedOff.push(value) }
    if (flag === '--target') out.target = validateTarget(parseJson(value, 'TARGET_INVALID'))
    if (flag === '--budget') out.budget = validateBudget(parseJson(value, 'BUDGET_INVALID'))
    if (flag === '--jobs') { out.jobs = Number(value); require(Number.isSafeInteger(out.jobs) && out.jobs >= 1 && out.jobs <= 4, 'JOBS_INVALID') }
    if (flag === '--electron') electron = value
    if (flag === '--host-root') hostRoot = value
    if (flag === '--report') { require(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}\.json$/.test(value), 'REPORT_NAME_INVALID'); out.report = value }
  }
  require(new Set(selectedCases).size === selectedCases.length && new Set(selectedOff).size === selectedOff.length, 'DUPLICATE_SELECTION')
  require(!out.checksOnly || !(selectedCases.length || selectedOff.length), 'SELECTION_CONFLICT')
  require(Boolean(electron) === Boolean(hostRoot), 'HOST_EXPLICIT_REQUIRED')
  if (electron && hostRoot) { require(path.isAbsolute(electron) && path.isAbsolute(hostRoot), 'HOST_PATH_INVALID'); out.hostRef = { electron, hostRoot } }
  out.full = !out.checksOnly && !selectedCases.length && !selectedOff.length
  out.caseIds = specs.filter(s => out.full || selectedCases.includes(s.id)).map(s => s.id)
  out.offIds = off.filter(g => out.full || selectedOff.includes(g.id)).map(g => g.id)
  if(out.mode==='live'){require(out.liveAuthorization==='current-profile-readonly'&&exactTarget(out.target)&&out.hostRef&&out.liveOutput&&out.reviewerRef&&!out.full&&!out.checksOnly&&selectedCases.length&&!selectedOff.length,'LIVE_UNAUTHORIZED');out.caseIds=selectedCases;require(liveSelectionAllowed(out.liveOutput,out.caseIds,specs),'LIVE_GROUP_SELECTION_INVALID');require(!Object.keys(out.budget).length&&out.jobs<=2,'LIVE_FIXED_PER_CELL_LIMITS')}else require(!out.liveAuthorization&&!out.liveOutput&&!out.reviewerRef,'LIVE_UNAUTHORIZED')
  return out
}

/** §3.1 计分接口。组合根注入固定生产接缝，runConfig 可传同一冻结与累计预算。 */
export async function runCase(caseSpec, runConfig = {}) {
  const mode=runConfig.mode??'offline';require(!runConfig.routeRef&&!runConfig.credentialRef&&(mode==='offline'||mode==='live'&&exactTarget(runConfig.target)&&runConfig.liveTransport&&typeof runConfig.ownerAdjudicate==='function'),'LIVE_UNAUTHORIZED')
  require(cases.listCases().includes(caseSpec), 'CASE_SPEC_NOT_REGISTERED')
  require(runConfig.caseVersion === undefined || runConfig.caseVersion === cases.CASE_VERSION, 'CASE_VERSION_MISMATCH')
  require(caseSpec.surface !== 'N' || runConfig.hostRef?.electron && runConfig.hostRef?.hostRoot, 'HOST_EXPLICIT_REQUIRED')
  const target = validateTarget(runConfig.target ?? placeholder)
  const frozen = runConfig.frozen ?? core.freezePackage({ repoRoot })
  try {
    return await core.runCase(caseSpec, { ...runConfig, mode, target, frozen, hostMode: 'required-real', caseVersion: cases.CASE_VERSION }, adapters)
  } finally {
    if (!runConfig.frozen) {
      frozen.verify()
      // 异常现场或未确认退出时不删除物理格。
      if (!fs.readdirSync(frozen.root).some(n => n.startsWith('cell-'))) frozen.cleanup()
    }
  }
}
export async function verify(options, notify = () => {}) {
  require(options.mode === 'offline', 'LIVE_UNAUTHORIZED')
  const { runVerification } = await import('./verify/runner.mjs')
  return runVerification(options, { registry, runCase, repoRoot, notify })
}

async function main() {
  const opt = parseRunOptions(process.argv.slice(2))
  if (opt.help) { console.log('node evals/tool-help-blind/run.mjs [--electron <绝对入口> --host-root <绝对宿主根>] [--target <JSON>] [--budget <JSON>] [--jobs 1..4] [--case <ID> ... | --off <OFF-ID> ... | --checks] [--report <新文件名.json>]；缺省离线全量，--list 仅列注册表。授权 live：--mode live --live-profile current-profile-readonly --live-output <组> --reviewer-ref <独立 Owner> --case <ID>（显式唯一批准目标/宿主，不含 OFF）。'); return }
  if (opt.list) { const r = registry(); console.log(JSON.stringify({ counts: r.counts, cases: r.specs.map(({id, actor, batch, surface, scenarioMode, size}) => ({id, actor, batch, surface, scenarioMode, size})), off: r.off.map(g => ({ id: g.id, variants: g.variants.map(v => ({ id:v.id, name:v.name })) })) }, null, 2)); return }
  if(opt.mode==='live'){const {runLiveBatch}=await import('./live/batch.mjs');const report=await runLiveBatch(opt,{registry,runCase,repoRoot,notify:r=>console.log(r.id,r.runStatus,r.grade??'null',r.usage?.externalRequests??0)});console.log(JSON.stringify(report.summary,null,2));if(!report.ok)process.exitCode=1;return}
  const output = opt.report && path.join(here, 'verify', opt.report)
  if (output) require(!fs.existsSync(output), 'REPORT_EXISTS')
  const report = await verify(opt, ({ id, ok, grade, code }) => console.log(id, ok ? '通过' : '未通过', grade ?? code ?? ''))
  if (output) fs.writeFileSync(output, JSON.stringify(report) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify(report.summary, null, 2))
  if (!report.ok) process.exitCode = 1
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.code ?? 'VERIFY_UNRESOLVED'); process.exitCode = 1 })
}
