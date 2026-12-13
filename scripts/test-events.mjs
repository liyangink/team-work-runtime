// 严格收集 node:test 事件：核对每个文件 summary、开始/结束栈、通过/跳过计数与进程退出码。
import path from "node:path"
import { digest } from "./test-pack.mjs"

const statusOf = (type, d) =>
  d.skip !== undefined && d.skip !== false
    ? "skip"
    : d.todo !== undefined && d.todo !== false
      ? "todo"
      : type === "test:pass"
        ? "pass"
        : /cancel|aborted/i.test(d.details?.failureType ?? "") || d.details?.aborted === true
          ? "cancel"
          : "fail"

const countKeys = ["tests", "passed", "failed", "skipped", "cancelled", "todo"]
const empty = () => ({ tests: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 })
const countsOf = (events) => {
  const c = empty()
  for (const e of events) {
    c.tests++
    c[{ pass: "passed", fail: "failed", skip: "skipped", cancel: "cancelled", todo: "todo" }[e.status]]++
  }
  return c
}
const exact = (a, b) => countKeys.every((k) => Number.isSafeInteger(a?.[k]) && a[k] === b[k])
const green = (c) => c.tests > 0 && c.passed === c.tests && c.failed === 0 && c.skipped === 0 && c.cancelled === 0 && c.todo === 0

export function collectEvents(root, files, raw, exitCode) {
  const errors = []
  const events = []
  const expected = new Set(files)
  const state = new Map(
    files.map((f) => [
      f,
      { stack: [], start: 0, end: 0, summary: null, paths: new Set(), events: [], enqueue: new Map(), dequeue: new Map(), wallMs: null },
    ]),
  )
  const fail = (code, file) => errors.push({ code, ...(file ? { file } : {}) })
  const relative = (f) => (typeof f === "string" ? path.relative(root, path.resolve(root, f)).split(path.sep).join("/") : null)
  const key = (d) => JSON.stringify([d.nesting, d.name, d.line, d.column])
  const add = (m, k) => m.set(k, (m.get(k) ?? 0) + 1)

  let rootSummary = null
  for (const record of raw) {
    const { type, data: d } = record ?? {}
    if (!d || typeof d !== "object") {
      fail("EVENT_INVALID")
      continue
    }
    const file = relative(d.file)
    if (type === "test:summary" && file === null) {
      if (rootSummary) fail("ROOT_SUMMARY_DUPLICATE")
      rootSummary = d
      continue
    }
    if (type === "test:plan") continue
    if (!expected.has(file)) {
      fail("EVENT_FILE_UNEXPECTED", file)
      continue
    }
    const s = state.get(file)
    if (type === "test:summary") {
      if (s.summary || s.stack.length) fail("FILE_SUMMARY_INVALID", file)
      s.summary = d
      s.wallMs = d.duration_ms
      continue
    }
    const wrapper = d.nesting === 0 && d.line === 1 && d.column === 1 && relative(d.name) === file
    if (wrapper) {
      if (type === "test:fail" || type === "test:pass") fail("FILE_WRAPPER_RESULT", file)
      continue
    }
    if (s.summary) {
      fail("EVENT_AFTER_SUMMARY", file)
      continue
    }
    if (!Number.isInteger(d.nesting) || d.nesting < 0 || typeof d.name !== "string" || !Number.isInteger(d.line) || d.line < 1 || !Number.isInteger(d.column) || d.column < 1) {
      fail("EVENT_LOCATION_INVALID", file)
      continue
    }
    if (type === "test:enqueue") {
      add(s.enqueue, key(d))
      continue
    }
    if (type === "test:dequeue") {
      add(s.dequeue, key(d))
      continue
    }
    if (type === "test:start") {
      if (s.stack.length !== d.nesting) {
        fail("TEST_PARENT_UNRESOLVED", file)
        continue
      }
      const names = [...s.stack.map((x) => x.name), d.name]
      const identity = JSON.stringify(names)
      if (s.paths.has(identity)) fail("TEST_PATH_DUPLICATE", file)
      s.paths.add(identity)
      s.start++
      s.stack.push({ ...d, path: names })
      continue
    }
    if (type !== "test:pass" && type !== "test:fail") {
      fail("EVENT_TYPE_INVALID", file)
      continue
    }
    const started = s.stack.at(-1)
    if (!started || key(started) !== key(d) || s.stack.length !== d.nesting + 1) {
      fail("TEST_RESULT_UNMATCHED", file)
      continue
    }
    s.stack.pop()
    s.end++
    const wallMs = d.details?.duration_ms
    if (!Number.isFinite(wallMs) || wallMs < 0) fail("TEST_DURATION_INVALID", file)
    const e = { file, path: started.path, line: d.line, column: d.column, nesting: d.nesting, status: statusOf(type, d), wallMs }
    events.push(e)
    s.events.push(e)
  }

  const fileProofs = {}
  for (const [file, s] of state) {
    const c = countsOf(s.events)
    const good = !!s.summary && s.summary.success === true && exact(s.summary.counts, c) && s.start === s.end && s.stack.length === 0 && s.end === c.tests && green(c) && Number.isFinite(s.wallMs) && s.wallMs >= 0
    const completed = new Map()
    for (const e of s.events) add(completed, JSON.stringify([e.nesting, e.path.at(-1), e.line, e.column]))
    const queueOk = [s.enqueue, s.dequeue].every((m) => m.size === completed.size && [...completed].every(([k, n]) => m.get(k) === n))
    if (!good || !queueOk) fail("FILE_PROOF_INCOMPLETE", file)
    fileProofs[file] = { ok: good && queueOk, counts: c, wallMs: s.wallMs, eventDigest: digest(s.events) }
  }

  const counts = countsOf(events)
  if (!rootSummary || rootSummary.success !== true || !exact(rootSummary.counts, counts) || !green(counts)) fail("ROOT_PROOF_INCOMPLETE")
  if (exitCode !== 0) fail("PROCESS_NONZERO")
  return { ok: errors.length === 0, counts, events, fileProofs, errors, eventDigest: digest(events), rootWallMs: rootSummary?.duration_ms ?? null }
}
