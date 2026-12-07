// 实体清点原语，拒绝链接/特殊实体并重读所有字节。
import {walk,stableRead,sha} from './physical.mjs'
export function auditFileTree(root){const files=walk(root),rows=files.map(p=>({path:p,sha256:sha(stableRead(root,p))}));return {files,rows}}
