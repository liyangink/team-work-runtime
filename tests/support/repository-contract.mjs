import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const projectRoot = path.resolve(path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../"), "..")
const read = (relativePath) => readFile(path.join(projectRoot, relativePath), "utf8")

async function actualHelp(cmd){const { tw }=await import("../../runtime-v3/cli.mjs");return tw(['help',cmd].filter(Boolean),{projectRoot,userRulesRoot:null})}

export { access, actualHelp, assert, copyFile, createHash, execFile, fileURLToPath, mkdir, mkdtemp, path, projectRoot, promisify, read, readFile, readdir, rm, stat, test, tmpdir, writeFile }
