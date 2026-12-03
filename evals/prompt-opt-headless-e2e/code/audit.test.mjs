import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import {privateByteAudit} from './audit.mjs'
// 独立合成格，不读本机 HOME/真实认证；每次只检查自己新建的格内文件。
const auth={secret:'synthetic-marker-credential-489',ref:'SYNTHETIC_REFERENCE',route:{baseURL:'https://sample.invalid/route'},url:new URL('https://sample.invalid/route')}
function cell(t){const root=fs.mkdtempSync(path.join(fs.realpathSync('/tmp'),'twr-audit-canary-'));t.after(()=>{assert.equal(fs.realpathSync(root),root);fs.rmSync(root,{recursive:true})});const paths=['home/.dsh','home/.config','home/.cache','home/.local/share','tmp','scripts','project','evidence'];for(const p of paths){fs.mkdirSync(path.join(root,p),{recursive:true});fs.writeFileSync(path.join(root,p,'safe.txt'),'only synthetic public text')}return {base:root,paths}}
test('完整获准物理格，包括 HOME、XDG、TMP、脚本及项目的无匹配合成正例',t=>{const c=cell(t),r=privateByteAudit(c,auth);assert.equal(r.scope,'entire-physical-cell-base');assert.equal(r.filesChecked,c.paths.length);assert.equal(r.match,false)})
test('任何可写子区的合成认证/路线 canary 都拒绝，错误不回显匹配内容和路径',t=>{const c=cell(t);for(const [i,p]of c.paths.entries()){const f=path.join(c.base,p,'canary.txt'),v=[auth.secret,auth.route.baseURL,auth.ref][i%3];fs.writeFileSync(f,v);assert.throws(()=>privateByteAudit(c,auth),e=>e.message.includes('禁止持久化')&&!e.message.includes(v)&&!e.message.includes(c.base));fs.unlinkSync(f)}assert.equal(privateByteAudit(c,auth).match,false)})
test('格内合成链接不被跟随，拒绝不能证明完整审计的路径类型',t=>{const c=cell(t),p=path.join(c.base,'tmp/link');fs.symlinkSync(path.join(c.base,'project/safe.txt'),p);assert.throws(()=>privateByteAudit(c,auth),/链接或特殊文件/)})
