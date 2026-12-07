// 当前门的实跑与拒绝必须逐项闭合；不从旧分母或未运行行推断。
export function gateCounts(report){return Object.fromEntries(['Z1','Z2','Z3','Z4','Z5','Z6','Z7'].map(key=>[key,{status:report.gates[key]===true?'pass':report.gates[key]===false?'fail':'not-run'}]))}
