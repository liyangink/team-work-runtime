// 退出后核每一实体文件、静态树、私有哨兵及业务字节；不信任 worker 的 passed 声明。
import {walk,stableRead,sha,invariant} from './physical.mjs'
import {contentScanner,privatePathMarkers} from '../judge/content.mjs'
import {auditFileTree} from './file-worker.mjs'

export function verifyCellTree({cell,frozen,hostRef,root,scripts,privateValues=[]}){
  const {files}=auditFileTree(cell.root),privateMarker=JSON.parse(stableRead(cell.root,'evidence/private-canary.txt')).marker;
  const paths=privatePathMarkers(frozen.repoRoot,hostRef?.hostRoot),policy={privateValues:[...paths,...privateValues],canaries:[{value:privateMarker,allowedPaths:['evidence/private-canary.txt']}]};
  const scanner=contentScanner(policy),transportScanner=contentScanner({privateValues}),forbidden=new Set(),findings=[],known=new Set(['project','public','executor','dsh','sample-home','tmp','sessions','logs','evidence','xdg']);let bytes=0,dirs=0;
  // 路径本身也可能含私有值；此时仅导出路径摘要，不允许位置诊断成为新的外发通道。
  const pathScan=rel=>scanner.scan(rel),note=(rel,location,hits,b,pathHits=pathScan(rel))=>{
    for(const {code} of hits){forbidden.add(code);findings.push({code,location,relativePath:pathHits.length?null:rel,relativePathSha256:sha(rel),...(b?{bytes:b.length,fileSha256:sha(b)}:{})})}
  };
  walk(cell.root,['.'],{visit:(rel,s)=>{if(!s.isDirectory())return;dirs++;if(!rel)return;if(!known.has(rel.split('/')[0]))forbidden.add('CELL_ROOT_UNEXPECTED');const hits=pathScan(rel);note(rel,'path',hits,null,hits)}});
  for(const rel of files){const b=stableRead(cell.root,rel);bytes+=b.length;if(!known.has(rel.split('/')[0]))forbidden.add('CELL_ROOT_UNEXPECTED');
    const pathHits=pathScan(rel);note(rel,'path',pathHits,b,pathHits);
    // 真实认证、路由标记必须全树检查；私有来源和通用模式仍按原业务文件边界审查。
    const hits=rel.startsWith('project/')&&!rel.startsWith('project/.team-work/')&&!rel.startsWith('project/.blind-private/')?scanner.scan(b,{relativePath:rel,publicView:false}):transportScanner.scan(b,{relativePath:rel,publicView:false,checkGeneric:false});
    note(rel,'content',hits,b,pathHits)
  }
  const publicTree=Object.keys(cell.publicDigests).sort(),executorFiles=walk(cell.scripts,['.']);invariant(JSON.stringify(walk(cell.view,['.']))===JSON.stringify(publicTree)&&JSON.stringify(executorFiles)===JSON.stringify([...scripts].sort())&&executorFiles.every(p=>sha(stableRead(cell.scripts,p))===sha(stableRead(root,p))),'CELL_STATIC_TREE_CHANGED');
  return {ok:forbidden.size===0,filesChecked:files.length,directoriesChecked:dirs,bytesChecked:bytes,linksChecked:true,canaryVerified:scanner.scan(privateMarker).some(x=>x.code==='PRIVATE_CANARY'),violations:[...forbidden],findings}
}
