// 仅消费 node:test 的框架事件；测试自身的 stdout/stderr 不能生成机器通过记录。
export default async function* report(source) {
  for await (const {type,data} of source) {
    if (['test:enqueue','test:dequeue','test:start','test:pass','test:fail','test:summary','test:plan'].includes(type)) {
      const {name,file,line,column,nesting,testNumber,skip,todo,counts,success,duration_ms,details}=data
      yield JSON.stringify({type,data:{name,file,line,column,nesting,testNumber,skip,todo,counts,success,duration_ms,details:details&&{duration_ms:details.duration_ms,type:details.type,failureType:details.error?.failureType,aborted:details.error?.name==='AbortError'||String(details.error?.stack??'').startsWith('AbortError:')}}})+'\n'
      if(type==='test:fail'&&!todo)process.stderr.write(String(name)+'：'+String(details?.error?.stack??details?.error?.message??'测试未完成')+'\n')
    } else if (type==='test:stderr'||type==='test:stdout') {
      // 诊断保留于普通 stderr，未经验证的文本不进入机器事件。
      process.stderr.write(data.message)
    }
  }
}
