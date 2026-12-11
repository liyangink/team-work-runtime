import { cardView,decisionView,roleModel } from "./v3-fixtures.mjs"
// v3 不变量与台账编码/消解测试（合并版，使用共享夹具）
// 覆盖：I1 路径安全、I2 名字寻址、I3 重建、I4 目录推导、I6 不信声称、I9 路由、I10 无半态
// 台账：E2E-01/02/05/09/10/15/16/19/20
import test from "node:test"
import assert from "assert/strict"
import { writeFile, rm, readFile, mkdir } from "node:fs/promises"
import path from "node:path"

import { fixtureTw as tw } from "./v3-fixtures.mjs"
import { initTask, loadTask } from "../../runtime-v3/store.mjs"
import { registerDelivery } from "../../runtime-v3/intake.mjs"
import { deriveTask, authorizedExpertReview, executionContractOf } from "../../runtime-v3/derive.mjs"
import { artifactFingerprints, reviewChainFingerprint } from "../../runtime-v3/gate.mjs"
import { makeProject, autoCaller, caller, openTask, seedDispatch, seedConvergedStage, asLegacySemantics, FIX_WORKFLOW, FIX_POLICY } from "./v3-fixtures.mjs"

export { FIX_POLICY, FIX_WORKFLOW, artifactFingerprints, asLegacySemantics, assert, authorizedExpertReview, autoCaller, caller, cardView, decisionView, deriveTask, executionContractOf, initTask, loadTask, makeProject, mkdir, openTask, path, readFile, registerDelivery, reviewChainFingerprint, rm, roleModel, seedConvergedStage, seedDispatch, test, tw, writeFile }
