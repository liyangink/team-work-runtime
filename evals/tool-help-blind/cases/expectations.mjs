// 合成业务脚本的排他职责，独立裁判仍从实际终态取真值。
const groups={lead:['Q01','Q02','Q07','V07','V08'],member:['Q03','Q04','Q05','V01','V02','V03','V06'],recovery:['Q06','V04','V05'],correction:['Q08','X03','X38']}
export function fixtureSeed(key){return Object.keys(groups).find(k=>groups[k].includes(key))??null}
export const classifiedGoals=Object.freeze(Object.values(groups).flat())
