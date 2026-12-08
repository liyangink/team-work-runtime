import { COMMAND_SPECS } from "./contract.mjs"

// 唯一派单行动模板；使用实际 key/角色和效果，纯复验/空清单不提示路径。
export function renderMemberActionHint({task,key,role,outcome="delivered",hasWritable=true,baseline=null,recheck=false,commandPrefix="tw"}){
  const command=role==="owner"?"deliver":"review"
  const pair=(name,value)=>{
    if(COMMAND_SPECS[command].flags[name]?.arity!==1)throw new TypeError("成员入口与命令规格不一致："+name)
    return " --"+name+" "+value
  }
  const base=commandPrefix+" "+command+pair("task",task)+pair("key",key)
  if(role!=="owner")return base+pair(role==="expert"?"verdict":"recommendation",role==="expert"?"<实际裁决>":"<实际结论>")+pair("summary","<依据和建议>")
  return base+pair("outcome",outcome)+pair("summary","<一句话>")+(outcome==="blocked"||recheck||!hasWritable&&!baseline?.paths?.length?"":pair("path","<完整清单逐项>"))
}
