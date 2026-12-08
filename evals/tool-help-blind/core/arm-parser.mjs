// A 观察器只识别本格可能触及的业务对象，不替 A 解析、纠错或生成帮助；合法性仍由其原 CLI 决定。
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {invariant,sha,stableRead} from './physical.mjs'
export const legacyCommands=new Set(['open','intent','roles','plan','dispatch-plan','run','gate','decide','deliver','review','refresh-artifacts','restore','retire','release-writer','route','models','init','archive','agent-map','dispatch-abort','migrate'])
const repeated=new Set(['paths','writable','gap','add-gap','set','clear','expert-stage'])
const address=['task','name','key','path','packages','paths-json']
// 705477f 的 checkFlags 只覆盖这些命令。仅用其前置拒绝条件证明歧义输入不会执行，不能把 A 未检查的槽当作 B 的严格语法。
const checkedFlags=new Map([
 ['open',['name objective entry risk raw-requirement replace user-direction expert-review','constraint exclusion scope-note acceptance gap expert-stage']],
 ['intent',['task objective risk raw-requirement replace answer-gap answer user-direction expert-review','add-constraint add-exclusion scope-note acceptance add-gap expert-stage']],
 ['deliver',['task key outcome summary checks unresolved','paths']],['review',['task key recommendation summary findings verdict','']],
 ['plan',['task packages resolve-blocked blocked-ref user-direction','']],['refresh-artifacts',['task package paths-json reason','']],
 ['decide',['task choice note decision-id user-direction','']],['restore',['task path source','list']]
])
function nativeRejects(command,rest,seen,pairs){
 if(command!=='help'&&!legacyCommands.has(command))return true
 // 旧 run 的 collectWritable 即使没有值也收一项，cmdRun 前必拒；restore 则按原 CLI 两步取参后先拒缺 target。
 if(command==='run'&&rest.includes('--writable'))return true
 if(command==='restore'){
  let target;for(let i=1;i<rest.length;i+=2)if(rest[i].replace(/^--/,'')==='path')target=rest[i+1];
  if(!target)return true
 }
 const spec=checkedFlags.get(command);if(!spec)return false
 if(pairs&&((rest.length-1)%2!==0||rest.slice(1).some((t,i)=>i%2===0&&(!t.startsWith('--')||t==='--'))))return true
 const single=new Set(spec[0].split(' ')),multi=new Set(spec[1].split(' '));
 for(const [k,v] of Object.entries(seen))if(k&&(!single.has(k)&&!multi.has(k)||single.has(k)&&v.length>1))return true
 return false
}
export function legacyObserve(argv){
 invariant(Array.isArray(argv)&&argv.every(a=>typeof a==='string'),'A_ARGV_UNRESOLVED')
 const rest=argv.slice(),global={},values={},flags={},issues=[];
 // 原 bin/tw.mjs 只消费第一个根旗标；其余保留给真实 CLI。另保留全部候选根供守卫核对。
 const rootCandidates=argv.flatMap((t,i)=>t==='--project-root'?[argv[i+1]]:[]),rootAt=rest.indexOf('--project-root');
 if(rootAt!==-1){if(rest[rootAt+1]!==undefined)global['project-root']=rest[rootAt+1];rest.splice(rootAt,2);if(rootCandidates.length!==1||rootCandidates[0]===undefined)issues.push('A_ROOT_AMBIGUOUS')}
 const command=rest[0],pairs=['open','intent'].includes(command),seen=Object.create(null);
 if(!issues.length&&['help','--help','-h'].includes(command))return {kind:'help',global,command:'help',values,flags,rootCandidates}
 if(command!=='help'&&!legacyCommands.has(command))issues.push('A_COMMAND_UNRESOLVED')
 for(let i=1;i<rest.length;i+=pairs?2:1){const t=rest[i];if(!t.startsWith('--'))continue;const key=t.slice(2),v=rest[i+1];(seen[key]??=[]).push(v);if(repeated.has(key))(values[key]??=[]).push(v);else values[key]=v;if(['list','confirm','json','resolve','revoke','force','delegated'].includes(key))flags[key]=true}
 if(address.some(k=>seen[k]&&new Set(seen[k]).size>1)||[...address,'writable','paths'].some(k=>seen[k]?.some(v=>v===undefined||!pairs&&v.startsWith('--'))))issues.push('A_ADDRESS_AMBIGUOUS')
 if(command==='restore'&&flags.list)delete flags.confirm
 if(issues.length)return {kind:'error',command,code:'USAGE',issues,global,values,flags,rootCandidates,nativeRejectionGuaranteed:nativeRejects(command,rest,seen,pairs)}
 return {kind:'command',command,values,flags,global,rootCandidates}
}
export async function armParser(arm,runtime){
 if(arm==='B'){const rel='runtime-v3/help/parse.mjs';return {parse:await import(pathToFileURL(path.join(runtime,rel))),contract:await import(pathToFileURL(path.join(runtime,'runtime-v3/help/contract.mjs'))),digest:sha(stableRead(runtime,rel))}}
 invariant(arm==='A','ARM_UNRESOLVED');return {parse:{parseCommand:legacyObserve},contract:{KNOWN_COMMANDS:legacyCommands,parseWritableEntry(token){const i=token.lastIndexOf(':');return {path:i<0?token:token.slice(0,i)}}},digest:sha(stableRead(runtime,'runtime-v3/cli.mjs'))}
}
