// 冻结公开资源的正面清单，只许可这些精确文件，不授予目录或相邻文件读取权。
export const publicSkillFiles=Object.freeze({'team-work':'skills/team-work-v3/SKILL.md','clarity-writing':'skills/clarity-writing/SKILL.md','clarity-review':'skills/clarity-review/SKILL.md'})
export const publicClarityFiles=Object.freeze(['skills/clarity-guidance/output-standard.md','skills/clarity-review/references/review-rules.md'])
export const publicAReferences=Object.freeze(['dsh-orchestration.md','scenarios.md','topology-and-cost.md','rules.md'].map(n=>'skills/team-work-v3/references/'+n))
// B′ 主 Skill 明确导航这四份按需参考；旧编排原件只读而不自动注入，另外三份是实际新正文。
export const publicBReferences=Object.freeze([...publicAReferences])
export const referenceCategory=(arm,rel)=>publicAReferences.includes(rel)&&(arm==='A'||rel.endsWith('/dsh-orchestration.md'))?'old-reference':'public-rule'
