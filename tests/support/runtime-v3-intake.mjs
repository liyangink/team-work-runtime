// runtime-v3 intake/store 文件系统测试
// 规约映射：§3 E2E-05/09/10/16/17 消解、§2 I1/I8/I10

import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, readFile, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { initTask, loadTask, taskExists, validName, taskRoot } from "../../runtime-v3/store.mjs"
import { registerDelivery, registerReview } from "../../runtime-v3/intake.mjs"
import { digestValue } from "../../runtime-v3/domain/digests.mjs"
import { autoCaller, caller, asLegacySemantics, makeProject, openTask, seedDispatch, FIX_WORKFLOW as workflow, FIX_POLICY as policy } from "./v3-fixtures.mjs"

async function fixture() {
  const projectRoot=await makeProject()
  await openTask(projectRoot,"audit-x",{objective:"审查改动"})
  const task = await loadTask(projectRoot, "audit-x", { workflow, policy })
  return { projectRoot, task, dispatch: (detail) => seedDispatch(projectRoot, "audit-x", detail), reload: () => loadTask(projectRoot, "audit-x", { workflow, policy }) }
}

export { asLegacySemantics, assert, autoCaller, caller, digestValue, fixture, initTask, loadTask, makeProject, mkdir, mkdtemp, openTask, path, policy, readFile, readdir, registerDelivery, registerReview, seedDispatch, taskExists, taskRoot, test, tmpdir, validName, workflow, writeFile }
