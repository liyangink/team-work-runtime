// A 观察器只识别本格可能触及的业务对象，不替 A 解析、纠错或生成帮助；合法性仍由其原 CLI 决定。
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {invariant,sha,stableRead} from './physical.mjs'
export const legacyCommands=new Set(['open','intent','roles','plan','dispatch-plan','run','gate','decide','deliver','review','refresh-artifacts','restore','retire','release-writer','route','models','init','archive','agent-map','dispatch-abort','migrate'])
const repeated=new Set(['paths','writable','gap','add-gap','set','clear','expert-stage'])
export function legacyObserve(argv){
 invariant(Array.isArray(argv)&&argv.every(a=>typeof a==='string'),'A_ARGV_UNRESOLVED')
 const rest=argv.slice(),global={},values={},flags={};for(let i=0;i<rest.length;i++)if(rest[i]==='--project-root'){invariant(!Object.hasOwn(global,'project-root')&&typeof rest[i+1]==='string','A_ROOT_AMBIGUOUS');global['project-root']=rest[i+1];rest.splice(i,2);i--}
 const command=rest[0];if(['help','--help','-h'].includes(command)||!command)return {kind:'help',global,command:'help',values,flags}
 invariant(legacyCommands.has(command),'A_COMMAND_UNRESOLVED')
 const pairs=['open','intent'].includes(command),seen={}
 for(let i=1;i<rest.length;i+=pairs?2:1){const t=rest[i];if(!t.startsWith('--'))continue;const key=t.slice(2),v=rest[i+1];(seen[key]??=[]).push(v);if(repeated.has(key))(values[key]??=[]).push(v);else values[key]=v;if(['list','confirm','json','resolve','revoke','force','delegated'].includes(key))flags[key]=true}
 for(const k of ['task','name','key','path','packages','paths-json'])invariant(!seen[k]||new Set(seen[k]).size<=1,'A_ADDRESS_AMBIGUOUS')
 if(!pairs){for(const [k,v] of Object.entries(seen))for(const token of v)if(typeof token==='string'&&token.startsWith('--')&&['task','name','key','path','packages','paths-json','writable','paths'].includes(k))invariant(false,'A_ADDRESS_AMBIGUOUS')}
 if(command==='restore'&&flags.list)delete flags.confirm
 return {kind:'command',command,values,flags,global}
}
export async function armParser(arm,runtime){
 if(arm==='B'){const rel='runtime-v3/help/parse.mjs';return {parse:await import(pathToFileURL(path.join(runtime,rel))),contract:await import(pathToFileURL(path.join(runtime,'runtime-v3/help/contract.mjs'))),digest:sha(stableRead(runtime,rel))}}
 invariant(arm==='A','ARM_UNRESOLVED');return {parse:{parseCommand:legacyObserve},contract:{KNOWN_COMMANDS:legacyCommands,parseWritableEntry(token){const i=token.lastIndexOf(':');return {path:i<0?token:token.slice(0,i)}}},digest:sha(stableRead(runtime,'runtime-v3/cli.mjs'))}
}
