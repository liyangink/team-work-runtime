// 沙箱子进程的唯一入口；真实宿主持有会话直到结束并封口。
import {executeWorker} from './host-worker.mjs'
await executeWorker(JSON.parse(process.argv[2]))
