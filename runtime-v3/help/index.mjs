import {COMMAND_SPECS,publicParameters,commandUsage} from "./contract.mjs"
import {loadHelpGroup,COMMAND_GROUPS,nativeDescription} from "./content.mjs"

export async function getHelp(query,options={}){
  if(query.kind==="root"){
    const groups=COMMAND_GROUPS.map(g=>loadHelpGroup(g,options)),commands={}
    for(const name of ["status","gate","open","plan","decide","deliver","review","intent","roles","route","dispatch-plan","rules","models","restore","refresh-artifacts","retire","release-writer","archive","agent-map","init","migrate"])commands[name]=groups.find(g=>g.data?.commands?.[name])?.data.commands[name].summary??"查单命令帮助"
    const diagnostics=groups.flatMap(g=>g.diagnostics);return {ok:true,complete:!diagnostics.length,commands,...(diagnostics.length?{diagnostics}:{})}
  }
  if(query.kind==="command"){
    const command=query.command,spec=COMMAND_SPECS[command],group=loadHelpGroup(spec.group,options),d=group.data?.commands[command]
    return {ok:true,complete:group.complete,command,usage:commandUsage(command),summary:d?.summary,parameters:publicParameters(command).map(({flag,type,required,repeatable,enum:values,forbiddenWith,pairedWith,requiredWhen})=>({flag,...(required?{required:true}:{}),...(repeatable?{repeatable:true}:{}),...(values?{values}:{}),type,...(forbiddenWith?.length?{exclusive:forbiddenWith}:{}),...(requiredWhen?{when:requiredWhen}:{}),...(pairedWith?{with:pairedWith}:{})})),notes:d?.notes??[],examples:d?.examples??[],...(group.complete?{}:{diagnostics:group.diagnostics})}
  }
  const group=loadHelpGroup("topics",options),d=group.data?.topics["tw-dispatch"],native=nativeDescription("tw-dispatch",options)
  return {ok:true,complete:group.complete,topic:"tw-dispatch",parameters:native.parameterDescriptions,summary:d?.summary,notes:d?.notes,example:d?.example,...(group.complete?{}:{diagnostics:group.diagnostics})}
}
