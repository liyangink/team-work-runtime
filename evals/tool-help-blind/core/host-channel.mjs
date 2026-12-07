// 同进程真实宿主调用等待边界，异常与超时不能变成已收单。
export const defer=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});promise.catch(()=>{});return {promise,resolve,reject}}
export async function limited(promise,ms=15000){let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('HOST_WAIT_TIMEOUT'),{code:'HOST_WAIT_TIMEOUT'})),ms)})])}finally{clearTimeout(timer)}}
