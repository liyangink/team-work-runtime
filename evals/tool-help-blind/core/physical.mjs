// 可信端实体路径与原始字节；不把字符串前缀当作权限证明。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const sha = data => createHash('sha256').update(data).digest('hex')
export const same = (a,b) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.nlink === b.nlink
export const inside = (root, candidate) => { const rel = path.relative(root,candidate); return rel === '' || !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep) }
export function invariant(ok, code = 'PHYSICAL_UNRESOLVED') { if (!ok) { const error = new Error(code); error.code = code; throw error } }
export function relative(root, value) {
  invariant(typeof value === 'string' && value.length > 0 && !value.includes('\0'), 'PATH_INVALID')
  invariant(!value.split(path.sep).includes('..'), 'PATH_TRAVERSAL')
  const abs = path.resolve(root,value)
  invariant(inside(root,abs),'PATH_OUTSIDE')
  return path.relative(root,abs)
}
export function entity(root, value = '.', { missing = false } = {}) {
  const rel = relative(root,value)
  let absolute = root, stat = fs.lstatSync(root)
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(root) === root,'ROOT_NOT_PHYSICAL')
  for (const part of rel.split(path.sep).filter(Boolean)) {
    invariant(stat.isDirectory(),'PATH_ANCESTOR_NOT_DIRECTORY')
    absolute = path.join(absolute,part)
    try { stat = fs.lstatSync(absolute) } catch (error) {
      if (missing && error.code === 'ENOENT') return { absolute:path.join(root,rel), relative:rel, exists:false }
      throw error
    }
    invariant(!stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile() && stat.nlink === 1),'PATH_LINK_OR_SPECIAL')
    invariant(fs.realpathSync(absolute) === absolute,'PATH_ALIAS')
  }
  return {absolute,relative:rel,exists:true,stat}
}
export function stableRead(root, value) {
  const first = entity(root,value)
  invariant(first.stat.isFile(),'PATH_NOT_FILE')
  const fd = fs.openSync(first.absolute,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const opened = fs.fstatSync(fd)
    invariant(same(first.stat,opened) && opened.nlink === 1,'PATH_CHANGED')
    const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd)
    invariant(same(opened,after) && opened.size === after.size && opened.mtimeMs === after.mtimeMs && opened.ctimeMs === after.ctimeMs && same(opened,entity(root,value).stat),'FILE_CHANGED')
    return bytes
  } finally { fs.closeSync(fd) }
}
export function mkdirUnder(root, rel) {
  let next = root
  for (const part of relative(root,rel).split(path.sep).filter(Boolean)) {
    next = path.join(next,part)
    try { fs.mkdirSync(next,{mode:0o700}) } catch (error) { if (error.code !== 'EEXIST') throw error }
    invariant(entity(root,next).stat.isDirectory(),'PATH_NOT_DIRECTORY')
  }
  return next
}
export function stableWrite(root, value, bytes) {
  const target = entity(root,value,{missing:true})
  invariant(target.relative && (!target.exists || target.stat.isFile()),'PATH_NOT_FILE')
  mkdirUnder(root,path.dirname(target.relative))
  const flags = fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW | (target.exists ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL)
  const fd = fs.openSync(target.absolute,flags,0o600)
  try {
    const stat = fs.fstatSync(fd)
    invariant(stat.isFile() && stat.nlink === 1 && (!target.exists || same(stat,target.stat)) && same(stat,entity(root,value).stat),'PATH_CHANGED')
    fs.ftruncateSync(fd,0); fs.writeFileSync(fd,bytes)
    invariant(same(stat,entity(root,value).stat),'PATH_CHANGED')
  } finally { fs.closeSync(fd) }
}
export function walk(root, dirs = ['.'], {links = false, visit = () => {}} = {}) {
  const files = []
  function descend(rel) {
    const absolute = path.join(root,rel)
    // 坏链接夹具只记实体本身，不跟随。
    const stat = fs.lstatSync(absolute)
    if (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)) {
      invariant(links,'TREE_LINK_OR_SPECIAL'); visit(rel,stat); return
    }
    const a = entity(root,rel)
    visit(a.relative,a.stat)
    if (a.stat.isDirectory()) {
      const names = fs.readdirSync(a.absolute).sort()
      invariant(same(a.stat,entity(root,rel).stat),'TREE_CHANGED')
      for (const name of names) descend(path.join(rel,name))
    } else files.push(a.relative)
  }
  for (const rel of dirs) descend(relative(root,rel)||'.')
  return [...new Set(files)].sort()
}
export function digestMap(map) { return sha(Object.entries(map).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([p,h])=>h+'  '+p+'\n').join('')) }
export function hashes(root, list = walk(root)) { return Object.fromEntries(list.map(rel=>[rel,sha(stableRead(root,rel))])) }
export function copyFiles(src,dst,list,{readonly=true}={}) {
  for (const rel of list) {
    const from = entity(src,rel), bytes = stableRead(src,rel)
    invariant(from.stat.isFile(),'COPY_INPUT_NOT_FILE')
    mkdirUnder(dst,path.dirname(rel))
    fs.writeFileSync(path.join(dst,rel),bytes,{ flag:'wx', mode:readonly ? (from.stat.mode & 0o111 ? 0o500 : 0o400) : 0o600 })
    invariant(sha(stableRead(dst,rel))===sha(bytes),'COPY_DIGEST_MISMATCH')
  }
  return hashes(dst,list)
}
export function lockTree(root) {
  const dirs=[]
  walk(root,['.'],{visit:(rel,stat)=>{if(stat.isDirectory()) dirs.push(rel)}})
  for(const dir of dirs.reverse()) fs.chmodSync(path.join(root,dir),0o500)
}
// 只允许删除本轮生成并仍为同一实体的独占根；只解锁该树的实体目录，绝不跟随坏链接。
export function ownedRoot(parent,prefix) {
  const root = fs.mkdtempSync(path.join(parent,prefix)); fs.chmodSync(root,0o700)
  const stat = fs.lstatSync(root)
  return {root,remove(){
    invariant(same(stat,fs.lstatSync(root)) || stat.dev===fs.lstatSync(root).dev&&stat.ino===fs.lstatSync(root).ino,'OWNED_ROOT_REPLACED')
    invariant(fs.realpathSync(root)===root && inside(parent,root),'CLEANUP_OUTSIDE')
    function unlock(dir){ fs.chmodSync(dir,0o700); for(const n of fs.readdirSync(dir)){ const p=path.join(dir,n),s=fs.lstatSync(p); if(s.isDirectory()&&!s.isSymbolicLink()) unlock(p) } }
    unlock(root); fs.rmSync(root,{recursive:true,force:false})
  }}
}
