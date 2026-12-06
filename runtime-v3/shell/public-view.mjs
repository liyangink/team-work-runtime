// 公共外壳只从已核业务事实构造视图；不参与领域授权、证据有效性或持久化。
import { digestValue } from '../domain/digests.mjs'
import { failureBusinessRef } from '../domain/check-scope.mjs'
import { needsExplicitDecisionId } from '../help/contract.mjs'
import { checkIdentity, checkRefIdentity } from "../domain/check-observations.mjs"
import { reportEvidence } from '../domain/evidence.mjs'

const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const pick=(v,keys)=>Object.fromEntries(keys.split(' ').filter(k=>v?.[k]!==undefined).map(k=>[k,v[k]]))
const rows=(v,fn)=>Array.isArray(v)?v.map(fn):undefined
const same=(a,b)=>digestValue(a??null)===digestValue(b??null)
const unique=values=>values.filter((v,i)=>values.findIndex(x=>same(x,v))===i)
const present=(key,value)=>value===undefined?{}:{[key]:value}

// 公开契约中的 optional 是键缺省，而非 JS undefined。只构造真正的 JSON 值；
// 不用 stringify/parse 静默吞掉数组项、非有限数或其他不可表示的事实。
export function publicJson(value) {
  const visiting = new Set()
  const invalid = () => Object.assign(new Error('公开结果包含不可无损表示的业务事实；请核原记录。'), { code: 'STATE_CORRUPT' })
  function convert(v) {
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v
    if (typeof v === 'number' && Number.isFinite(v) && !Object.is(v, -0)) return v
    if (!v || typeof v !== 'object' || visiting.has(v)) throw invalid()
    visiting.add(v)
    try {
      if (Array.isArray(v)) {
        if (Object.keys(v).length !== v.length) throw invalid()
        return Array.from(v, convert)
      }
      const prototype = Object.getPrototypeOf(v)
      if (prototype !== Object.prototype && prototype !== null || Reflect.ownKeys(v).length !== Object.keys(v).length) throw invalid()
      return Object.fromEntries(Object.entries(v).filter(([, item]) => item !== undefined).map(([key, item]) => [key, convert(item)]))
    } finally { visiting.delete(v) }
  }
  return convert(value)
}
const file=f=>pick(f,'path kind digest digestAlgorithm bytesDigest size mode')
const version=r=>pick(r,'stage package reportId ver round role outcome recommendation')
const actor=a=>typeof a==='string'?a:{...pick(a,'role proof'),...present('sessionId',a?.proof==='host-bound'?a.bindingRef:undefined)}
// 具名签封授权尚未发生签署证明，不能以 proof 缺省把不同接收会话合并。
function permissionHolder(holder,verb){
 if(typeof holder==='string')return holder
 if(verb==='signSeal')return {role:holder.role,sessionId:holder.bindingRef}
 if(holder.role==='Owner'&&holder.bindingRef?.startsWith('owner:'))return {role:holder.role,package:holder.bindingRef.slice(6)==='(solo)'?null:holder.bindingRef.slice(6)}
 if(holder.bindingRef===holder.role?.toLowerCase()+':slot'||holder.bindingRef==='lead'||holder.bindingRef==='human')return {role:holder.role}
 return {...pick(holder,'role proof'),...present('sessionId',holder.bindingRef)}
}
const resource=r=>{
  const [a,b,c,d]=r?.address??[], [entry,life]=String(r?.life??'').split(':')
  const lifetime={...present('stageInstance',entry||undefined),...present('packageInstance',life)}
  if(['file','tree'].includes(r?.type))return {path:a,kind:b,...(c!=='restore-target'?{package:c==='null'?null:c}:{}),...lifetime}
  if(['report','session'].includes(r?.type)&&a!=='retired-writer')return {stage:a,role:b,package:c==='(solo)'?null:c,...present('key',d),...lifetime}
  if(['package','baseline'].includes(r?.type))return {stage:a,package:b==='(solo)'?null:b,...lifetime}
  if(r?.type==='session'&&a==='retired-writer')return {sessionId:b}
  return {stage:a,kind:r?.type,subject:r?.address?.slice(1),...lifetime}
}
function evidence(ref){
  if(!object(ref))return ref
  if(ref.failureRef)return {...pick(ref,'package name result status'),failure:failureBusinessRef(ref.failureRef)}
  if(ref.type&&ref.taskInstance){
    return {...pick(ref,'type stage package reportId ver check checkId failureId feature outcome to purpose digest slot'),...present('files',rows(ref.files,file)),...present('selection',ref.selection?pick(ref.selection,'choice basis'):undefined),...present('stageInstance',ref.stageEntrySeq),...present('packageInstance',ref.packageLife)}
  }
  if(ref.address&&ref.life)return resource(ref)
  return {...pick(ref,'path kind package role reportId ver requestId effect reason digest expected actual name description result code status check checkId failureId previous current dispatchKey key waveId sessionId'),...present('baseline',ref.baseline?version(ref.baseline):undefined)}
}
function businessValue(value){
 if(Array.isArray(value))return value.map(businessValue)
 if(!object(value))return value
 if(value.taskInstance&&value.type)return value.address?resource(value):evidence(value)
 if(value.failureRef)return adjustment(value)
 if(value.presets||value.items||value.successors)return accessDraft(value)
 if(value.id&&value.writable)return pkg(value)
 return Object.fromEntries(Object.entries(value).filter(([k])=>!['taskInstance','keyId','batchId','parentKeyRef','changeId','ownerRef','changeRef','resourceBinding','grantRefs','snapshotRef','authorRefs','commitSeq','sealId','scopeFingerprint','intakeFingerprint','baseFingerprint'].includes(k)).map(([k,v])=>[k,businessValue(v)]))
}
function scopeBounds(scope){
  if(!scope)return {}
  const value=pick(scope,'effect choice mode source path fromDigest toDigest digest action form purpose reason package baselineVersion edge gate field choices outcome')
  if(scope.before!==undefined||scope.after!==undefined){value.before=businessValue(scope.before);value.after=businessValue(scope.after)}
  if(scope.subjects)value.subjects=scope.subjects.map(s=>({...file(s),package:s.package??null,stageInstance:s.stageEntrySeq,packageInstance:s.ownerLife}))
  if(scope.baseline)value.baseline=version(scope.baseline)
  return value
}
// targets 只有在持有人、动作、值界、寿命、次数、失效条件及变化完全等价时才合并。
export function permissionSummary(items=[],change){
  const result=[]
  for(const row of items){
    const item=row.item??row,validity=item.validity,holder=permissionHolder(row.holder??'Lead',item.verb),target=resource(item.resource)
    const {stageInstance,packageInstance,...businessTarget}=target
    const bounds=scopeBounds(item.scope),common={holder,verb:item.verb,...(Object.keys(bounds).length?{bounds}:{}),uses:validity?validity.uses:null,term:validity?{start:validity.start,until:validity.until}:null,
      conditions:validity?.invalidIf?.map(v=>({target:resource(v.resource),version:v.version}))??[],...present('change',change)}
    const found=result.find(r=>same(pick(r,'holder verb bounds uses term conditions change'),common))
    // 对新增/保留行，阶段及包实例相异时可合并业务 targets（实例仍在每个 target 内）。
    const t={...businessTarget,...present('stageInstance',stageInstance),...present('packageInstance',packageInstance)}
    if(found&&!found.targets.some(x=>same(x,t)))found.targets.push(t)
    else if(!found)result.push({...common,targets:[t]})
  }
  return publicJson(result)
}
function authority(a){
 if(!a)return undefined
 if(a.status==='unknown')return pick(a,'status reason')
 const required=(a.requested??[]).map(r=>({...r,holder:r.holder??'Lead'})),missing=a.missing??[]
 const match=(r,m)=>r.verb===m.verb&&same(r.resource,m.resource)&&same(r.scope,m.scope)
 const allowed=required.filter(r=>!missing.some(m=>match(r,m))),needs=required.filter(r=>missing.some(m=>match(r,m)))
 return {required:[...permissionSummary(allowed,'covered'),...permissionSummary(needs.length?needs:missing,'missing')],...present('permissionClaims',a.permissionClaims?rows(a.permissionClaims,businessValue):undefined),...(!a.permissionClaims&&a.grantChanges?{changes:[...permissionSummary(a.grantChanges.add,'add'),...permissionSummary(a.grantChanges.remove,'remove'),...permissionSummary(a.grantChanges.revoke,'revoke')]}:{})}
}
const writable=w=>typeof w==='string'?w:pick(w,'path artifactKind output kind')
const pkg=p=>({...pick(p,'id model effort source done dependsOn'),...present('writable',rows(p.writable,writable))})
function adjustment(r){return r&&{...pick(r,'field obligation reason before after remainingObligations newWaiver failureDescription'),failure:failureBusinessRef(r.failureRef??r.failure)}}
function memberOptions(options,mapper){return (options??[]).map((r,i)=>({item:i+1,...mapper(r)}))}
export function memberEvidenceView({effect,requires,repairFor,recheck,evidence:needed,checkScopeOptions,failureOptions,failureDescriptions,checkCatalog}={}){
  const materials=unique([...(requires??[]),...(recheck?.requires??[])].filter(r=>r.type==='material').map(evidence))
  return publicJson({...present('effect',effect),...(materials.length?{materials}:{}),...(checkCatalog?{checks:checkCatalog.map(r=>({...pick(r,'checkId description required'),...(r.failureRef?{failure:failureBusinessRef(r.failureRef)}:{})}))}:recheck?{checks:memberOptions(recheck.checks,r=>({...evidence(r),result:'fail'}))}:{}),...(repairFor?.length?{repairs:memberOptions(repairFor,r=>({...evidence(r),result:'fail'}))}:{}),...present('requestedEvidence',needed?pick(needed,'paths checks'):undefined),...(failureOptions?.length?{failures:memberOptions(failureOptions,r=>({...evidence(r),description:failureDescriptions?.[failureOptions.indexOf(r)]}))}:{}),...(checkScopeOptions?.length?{adjustments:memberOptions(checkScopeOptions,r=>({...adjustment(r.adjustment??r),failure:failureBusinessRef(r.failureRef),...(r.ownerRef?{owner:evidence(r.ownerRef)}:{})}))}:{})})
}
function recoveryEffect(e){
  if(!e)return undefined
  return {...pick(e,'action dispatchKey reportVersion blockedSummary reason replaces retake purpose effect previousReportId previousVer removed added kept'),...present('range',rows(e.range,writable)),...present('evidence',e.evidence?pick(e.evidence,'paths checks'):undefined),...present('baseline',e.baseline?evidence(e.baseline):undefined),...present('requestedBy',e.expertRef?evidence(e.expertRef):undefined),...present('previousFiles',rows(e.previousFiles,file)),...present('files',rows(e.files,file)),...(e.delta?{planChanges:(e.delta.changes??[]).map(c=>({id:c.id,before:c.before?pkg(c.before):null,after:c.after?pkg(c.after):null})),...present('order',e.delta.topology?{before:e.delta.topology.before.map(x=>pick(x,'id dependsOn')),after:e.delta.topology.after.map(x=>pick(x,'id dependsOn'))}:undefined)}:{}),...present('scopeChanges',rows(e.scopeChanges,adjustment))}
}
function accessDraft(a){return a&&{presets:rows(a.presets,r=>pick(r,'name package uses')),items:rows(a.items,r=>pick(r,'holder verb package role path kind outcome gate uses until bindingRef effects fromDigest toDigest baselineVersion choices blockedRef action field before after source mode sessionId form subjects purpose')),exclude:rows(a.exclude,r=>pick(r,'holder verb package role path kind outcome gate uses until bindingRef effects fromDigest toDigest baselineVersion choices blockedRef action field before after source mode sessionId form subjects purpose')),successors:rows(a.successors,r=>({...pick(r,'from to outcome writable'),...present('packages',rows(r.packages,pkg)),...present('access',accessDraft(r.access))}))}}
function contract(c){
  if(!c)return undefined
  return {...pick(c,'objective constraints exclusions waivers acceptance expertReview routeRequests rawRequirement userNotes'),scope:c.scope&&pick(c.scope,'entry completion outputs notes stageOutputs declaredEntry declaredOutputs'),...present('singleOwner',c.singleOwner&&pick(c.singleOwner,'writable stageWritables')),roles:rows(c.roles,r=>pick(r,'roleId role model effort source state')),packages:rows(c.packages,pkg),...present('access',accessDraft(c.access)),...present('checkScopeChanges',rows(c.checkScopeChanges,adjustment))}
}
function factValue(field,value){
  if(field==='intent.access')return accessDraft(value)
  if(field?.startsWith('intent.checkScopeChanges'))return Array.isArray(value)?rows(value,adjustment):adjustment(value)
  return businessValue(value)
}
function confirmationFacts(f){
  const diff=f.diff&&{...pick(f.diff,'basis unchangedFolded notice'),changes:rows(f.diff.changes,c=>{
    const current=factValue(c.field,c.current),values=Array.isArray(current)?current:[current],inContract=c.field==='intent.checkScopeChanges'&&values.length&&values.every(v=>f.contract?.checkScopeChanges?.some(r=>same(adjustment(r),v)))
    return {...pick(c,'field itemRef label operation coverage'),...present('previous',factValue(c.field,c.previous)),...present('current',inContract?(Array.isArray(current)?values.map(v=>({failureId:v.failure.failureId,clauseId:v.obligation?.id})):{failureId:current.failure.failureId,clauseId:current.obligation?.id}):current)}
  })}
  const missing=rows(f.missing,m=>{const value=factValue(m.field,m.value),shown=f.diff?.changes?.some(c=>c.field===m.field&&same(c.itemRef??null,m.itemRef??null)&&same(factValue(c.field,c.current),value));const sameAdjustment=m.field==='intent.checkScopeChanges'&&(Array.isArray(value)?value:[value]).every(v=>f.contract?.checkScopeChanges?.some(r=>same(adjustment(r),v)));const key=m.field?.startsWith('intent.')?m.field.slice(7):null,fullSlot=f.contract?.checkScopeChanges?.length&&key==='acceptance'&&m.itemRef===undefined&&Array.isArray(value)&&value.length&&same(value,f.contract?.[key]);return {...pick(m,'field itemRef label'),...present('value',!shown&&!sameAdjustment&&!fullSlot&&(f.diff||f.baselineNotice||m.unmapped)?value:undefined)}})
  return {...pick(f,'title stage target mappingNotice baselineNotice humanConfirmations gaps answeredGaps'),...present('contract',contract(f.contract)),...present('diff',diff),...(missing?.length?{missing}:{}),...present('effect',recoveryEffect(f.effect)),...present('authority',authority(f.authority)),...present('permissions',f.permissions?permissionSummary(f.permissions,f.permissionClaims?'keep':undefined):undefined),...present('permissionClaims',f.permissionClaims?rows(f.permissionClaims,businessValue):undefined),...present('successors',rows(f.successors,s=>({...pick(s,'stage outcome to from writable'),...present('packages',rows(s.packages,pkg)),...present('access',accessDraft(s.access))})))}
}
// 只取原封条依赖的精确报告版；不以当前最新报告覆盖旧卡，也不把报告私有依据送到外壳。
export function acceptanceReportFacts(view,claims){
  if(!claims)return undefined
  const lookup=ref=>{
    const matches=(view.reports??[]).filter(r=>r.reportId===ref.reportId&&(r.ver??1)===ref.ver&&r.commitSeq===ref.commitSeq&&r.stageEntrySeq===ref.stageEntrySeq&&(r.package??null)===(ref.package??null)&&(r.packageLife??null)===(ref.packageLife??null))
    const r=matches.length===1?matches[0]:null
    if(!r||(ref.type&&!same(reportEvidence(view,r,ref.type,checkRefIdentity(ref)),ref)))throw Object.assign(new Error('验收依据所指原报告版不可唯一核验；保留原卡。'),{code:'STATE_CORRUPT',effect:'not-applied'})
    return r
  }
  const base=ref=>({...pick(ref,'reportId ver'),...present('package',ref.package)})
  const deliveries=unique((claims.material??[]).map(m=>({reportId:m.baseline.reportId,ver:m.baseline.ver,commitSeq:m.baseline.commitSeq,stageEntrySeq:m.stageEntrySeq,package:m.package,packageLife:m.ownerLife}))).map(ref=>{const r=lookup(ref);return {...base(ref),role:r.role,summary:r.payload?.summary,outcome:r.payload?.outcome}})
  const reviews=unique((claims.requires??[]).filter(r=>r.type==='review')).map(ref=>{const r=lookup(ref);return {...evidence(ref),role:r.role,summary:r.payload?.summary,recommendation:r.payload?.recommendation,...present('verdict',r.payload?.verdict?pick(r.payload.verdict,'outcome rationale confidence recommendedAction risks'):undefined)}})
  const checks=unique((claims.requires??[]).filter(r=>r.type==='check')).map(ref=>{const r=lookup(ref);const check=r.payload?.checks?.find(c=>checkIdentity(c)===checkRefIdentity(ref));return {...evidence(ref),...pick(check,'description note result')}})
  return publicJson({deliveries,reviews,checks})
}
function sealClaims(c,reports){return c&&{gate:c.subject?.gateOrRequest,purpose:c.purpose,material:rows(c.material,m=>({...pick(m,'path kind digestAlgorithm'),digest:m.bytesDigest??m.digest,package:m.package,baseline:version(m.baseline),stageInstance:m.stageEntrySeq,packageInstance:m.ownerLife})),...present('deliveries',reports?.deliveries),reviews:reports?.reviews??unique((c.requires??[]).filter(r=>r.type==='review').map(evidence)),checks:reports?.checks??unique((c.requires??[]).filter(r=>r.type==='check').map(evidence)),prerequisites:unique((c.requires??[]).filter(r=>['seal','transition','route'].includes(r.type)).map(evidence)),...present('route',c.subject?.transition?transition(c.subject.transition):undefined)} }

function transition(t){return {...pick(t,'kind outcome stage from to feature reason code values'),...present('edge',t.edge?pick(t.edge,'from to outcome'):undefined),...present('route',t.route?pick(t.route,'state feature outcome'):undefined),...present('choice',typeof t.decision==='string'?t.decision:t.decision?.choice)}}
function roundLimit(r){return r&&{...pick(r,'stage maximum limit round extraRounds'),exhausted:rows(r.exhausted,r=>({...pick(r,'package round rounds used limit allowed remaining budget maxRounds'),...(r.instance?{planVersion:r.instance.planStartSeq}: {})})),baselines:rows(r.baselines,v=>({package:v[0],reportId:v[1],ver:v[2]})),feedback:rows(r.feedback,v=>({reportId:v[0],ver:v[1]})),...present('retakeRequests',r.retakeRequests?rows(r.retakeRequests,evidence):undefined)}}
function issue(i){
  if(!object(i))return i
  return {...pick(i,'rule at flag path subject expected actual message code requirement reason recovery decisionId key waveId dispatchKeys route package role missingRoles outputs awaitingUser humanSeal staleFingerprint name result statement severity disposition failure'),...present('evidence',rows(i.evidence,evidence)),...present('scope',i.scope?pick(i.scope,'kind ids'):undefined),...present('missingKeys',i.missingKeys?permissionSummary(i.missingKeys):undefined)}
}
export function visibleDecisionCards(result){
  const seen=new Map(),sources=result.card?[result.card,result]:[result]
  // 原件字段比较包含普通卡专属事实；动态签发资格、重验阻碍不属于原件。
  const originals=['originalDigest','kind','stage','package','gateId','question','factsVersion','facts','factsDigest','choices','binding','intake','intakeFingerprint','template','sealClaims','acceptanceReports','defaultSigner','roundLimit','expertWait','requiresFreshSession','routeSelection','replaces','recovery','blockedRef','refresh','proposed']
  const frozen=card=>({...pick(card,originals.join(' ')),...present('question',card.question??card.reason)})
  const add=(card,stale,verified)=>{
    if(!card?.decisionId)return
    const previous=seen.get(card.decisionId)
    if(previous){
      const a=frozen(previous.card),b=frozen(card)
      for(const field of originals)if(a[field]!==undefined&&b[field]!==undefined&&!same(a[field],b[field]))throw Object.assign(new Error('同一决定 ID 的原事实或选项不一致；请核对原签发记录。'),{code:'STATE_CORRUPT'})
      if(previous.verified&&verified&&previous.stale!==stale)throw Object.assign(new Error('同一决定 ID 的重验结果不一致。'),{code:'STATE_CORRUPT'})
      if(previous.verified||!verified){previous.card={...card,...previous.card};return}
      card={...previous.card,...card}
    }
    seen.set(card.decisionId,{card,stale,verified})
  }
  // 原签发列表的顺序稳定；锁内重验比单卡或未重验列表优先。
  for(const source of sources){for(const c of source.pendingDecisions??[])add(c,false,Boolean(c.readinessCode&&c.readinessCode!=='unverified'));for(const c of source.staleDecisions??[])add(c,true,true)}
  for(const source of sources)if(source.choices||source.factsVersion)add(source,Boolean(source.stale),source.readinessCode&&source.readinessCode!=='unverified')
  return publicJson([...seen.values()].map(({card,stale})=>({...card,stale})))
}
function decisionCard(c){
  const facts=c.facts?confirmationFacts(c.facts):{...present('question',c.question??c.reason),...present('gate',c.gateId),...present('acceptance',sealClaims(c.sealClaims,c.acceptanceReports)),...present('signers',rows(c.signers,s=>({role:s.role,sessionId:s.bindingRef,...present('grantSource',s.grantSource?pick(s.grantSource,'by issuedAt uses remaining until'):undefined)}))),...present('defaultSigner',typeof c.defaultSigner==='string'?c.defaultSigner:c.defaultSigner?actor(c.defaultSigner):undefined),...present('roundLimit',roundLimit(c.roundLimit)),...present('modelChange',c.requiresFreshSession?businessValue(c.requiresFreshSession):undefined),...present('expertWait',c.expertWait?{...pick(c.expertWait,'outcome technical rationale confidence recommendedAction risks summary reportId ver'),...present('report',c.expertWait.expertRef?evidence(c.expertWait.expertRef):undefined)}:undefined),...present('routeSelection',c.routeSelection?pick(c.routeSelection,'route choice basis stage outcome from to replaces'):undefined),...present('template',c.template?pick(c.template,'version markdown text'):undefined)}
  return {...pick(c,'decisionId kind factsVersion stage'),facts,choices:rows(c.choices,v=>pick(v,'n label desc'))??[],readinessCode:c.stale?'stale':c.readinessCode??(c.blockers?.length?'blocked':'revalidate'),readiness:c.stale?'已失效':c.readiness??'确认时重验',...present('blockers',c.blockers?.length?c.blockers.map(issue):undefined)}
}
// 格式 2 的历史卡只复用公开呈现，不运行任何当前卡/授权判定。报告按原版精确读取。
function historicalDecision(d,view){
  const acceptanceReports=d.sealClaims?acceptanceReportFacts(view,d.sealClaims):undefined
  const card=decisionCard({...d,acceptanceReports}),facts=card.facts
  if(d.sealClaims)facts.acceptance={...sealClaims(d.sealClaims,acceptanceReports),directEvidence:rows(d.sealClaims.requires,evidence)}
  if(d.facts){
    // 旧原卡未必有新 field 字段。历史展示保留已冻结的原值，不靠新号折叠旧补全项。
    if(d.facts.missing?.length)facts.missing=d.facts.missing.map(m=>({...pick(m,'field label itemRef'),...present('value',businessValue(m.value))}))
    if(d.facts.diff)facts.diff={...pick(d.facts.diff,'basis unchangedFolded notice'),changes:rows(d.facts.diff.changes,c=>({...pick(c,'field itemRef label operation coverage'),...present('previous',businessValue(c.previous)),...present('current',businessValue(c.current))}))}
  }
  return {...pick(d,'decisionId kind gateId stage reason choices factsVersion'),facts,historyOnly:true}
}
function writerSafety(w){return w&&{...pick(w,'status required inflightKeys'),...present('conflicts',rows(w.conflicts,v=>pick(v,'waveId dispatchKey sessionId mappingStatus writable overlaps'))),...present('released',rows(w.released,v=>pick(v,'waveId dispatchKey sessionId method quote reason'))),...present('undelivered',rows(w.undelivered,v=>pick(v,'waveId dispatchKey')))} }
const inflightRow=(r)=>({...pick(r,'waveId role package round registered sessionId action accepted receiptVerified priorActivityConfirmed notificationConfirmed ok label provider model effort message code recovered continuation freshRebuilt aborted messageId rebuilt releasedRebuilt priorAgentId returnedSessionId sessionReset fix resume refollowed reused reason hostAttempted mappedAgentId'),key:r.key??r.dispatchKey,...present('sessionId',r.sessionId??r.mappedAgentId??r.expectedAgentId),...present('writerSafety',writerSafety(r.writerSafety)),...(r.registeredUnresolved?{registration:'unknown'}:{})})
const machineWave=(r,{inflight=false}={})=>{const full=r.continuation&&!r.expectedAgentId&&r.promptFull;return {...pick(r,'waveId role package round kind tier continuation modelRef modelSource expectedAgentId expectedAgentIdMissing sessionReset dependsOn writable registered mappedAgentId resumeNote promptFrozen briefVersion deliver scope'),[inflight?'key':'dispatchKey']:r.dispatchKey??r.key,prompt:full?r.promptFull:r.prompt,promptDigest:full?r.promptFullDigest:r.promptDigest}}
const top='task stage status stop code message note fix accepted reportId ver outcome effect recommendation added removed kept baselineUnchanged reviewedDigest changed replanned storageChanged repairedRoles unresolved missingRoles missingFields warnings path source digest size mode current baselineMismatch restored fromReport complete notInCurrentManifest archivedTo form cleaned previewToken operationId writerActivity retireMissing supersededKeys unchanged key decisionId writable noFiles addedRounds refreshed refreshReportId reportVersion blockedResolved recoveryAction requiredRoles version candidate approved package action reason aborted agent journalSeq configWarnings modelSettings callerReported sessionId operation choice choiceN idempotent replay agentId released revoked waveId retiredKeys releasedKeys aborted reason method quote route basis passed preHumanReady nextAction failures progress presentation semanticsVersion objective constraints exclusions waivers acceptance rawRequirement gaps scope entryId profile source tiers historyOnly history protocol intakeVersion skill writingSkill reviewSkill outputStandard rules userRulesRoot blockedPackages duplicateIssued needsDecisionId'

// 只有这个出口输出 PublicResult。help 有独立的静态声明形状，不把领域结果作为帮助数据透传。
export function project(result,{command,surface='cli'}={}){
  if(!object(result)||result.viewVersion===1)return publicJson(result)
  const base=result.card??{}, merged={...base,...result,ok:result.ok!==false&&base.ok!==false}
  const cards=visibleDecisionCards(result),pending=cards.filter(c=>!c.stale),stale=cards.filter(c=>c.stale)
  const out={viewVersion:1,ok:merged.ok,...pick(merged,top)}
  if(merged.checks)out.checks=rows(merged.checks,c=>pick(c,'name checkId description failureId result note'))
  if(merged.findings)out.findings=rows(merged.findings,f=>({...pick(f,'severity statement disposition failure'),...present('scope',f.scope?pick(f.scope,'kind ids'):undefined)}))
  if(merged.verdict)out.verdict=pick(merged.verdict,'outcome rationale confidence recommendedAction risks')
  if(Array.isArray(merged.registered))out.registered=rows(merged.registered,file)
  if(merged.selection)out.selection=Array.isArray(merged.selection)?merged.selection.map(writable):pick(merged.selection,'writeNow range upper paths stage package')
  if(merged.refresh)out.refresh={...pick(merged.refresh,'reportId package supersededCards'),files:rows(merged.refresh.files,file)}
  if(merged.brokenVersions)out.brokenVersions=rows(merged.brokenVersions,v=>pick(v,'source current stage reason code reportId ver digest fix'))
  if(cards.length){
    delete out.decisionId;delete out.choice;delete out.progress;delete out.note // 材料与结论由卡事实呈现，不再复制签发正文。
    const prepared=merged.decisionId&&['intent','plan','roles','refresh-artifacts'].includes(command)?merged.decisionId:null
    const renderCard=c=>({...decisionCard(c),...(prepared===c.decisionId?{prepared:true}:{})})
    out.pendingDecisions=pending.map(renderCard)
    if(stale.length)out.staleDecisions=stale.map(renderCard)
    out.needsDecisionId=needsExplicitDecisionId(cards)
  }
  if(merged.roles&&!cards.length){
   out.roles=Array.isArray(merged.roles)?merged.roles.map(r=>pick(r,'role modelRef model source tier tierProvenance state effort unresolved')):Object.entries(merged.roles).map(([role,modelRef])=>({role,modelRef,...pick(merged.details?.find(r=>r.role===role),'source tier tierProvenance state reason migratedFrom'),...present('effortState',merged.effortState?.[role]??(modelRef?modelRef.effort?'configured':'omitted':'unresolved')),...present('tierProvenance',merged.tierProvenance?.[role]),unresolved:(merged.unresolved??[]).includes(role)}))
 }
  if(merged.packages&&!cards.length)out.packages=merged.packages.map(pkg)
  if(Array.isArray(merged.changes)&&!cards.length)out.changes=merged.changes.map(c=>pick(c,'role from to tier tierProvenance resolved cleared'))
  if(merged.materials)out.materials=merged.materials.map(r=>({...version(r),files:rows(r.files,file)}))
  if(merged.reports)out.reports=merged.status==='format-read-only'?merged.reports.map(r=>({...version(r),summary:r.payload?.summary,checks:r.payload?.checks,files:rows(r.files,file)})):merged.reports.map(version)
  if(merged.status==='format-read-only'&&merged.history){
    out.scope=pick(merged.scope,'entry completion outputs notes')
    out.history=merged.history.map(({type,seq,at,detail:d={}})=>({type,seq,at,detail:type==='decision-issued'?historicalDecision(d,{journal:merged.history,reports:merged.reports}):type==='decided'?{...pick(d,'decisionId gateId choice grant note reason'),...present('submittedBy',d.submittedBy?actor(d.submittedBy):undefined),...present('signedBy',d.signedBy?actor(d.signedBy):undefined)}:type==='dispatched'?{...pick(d,'stage role package round key kind writable prompt promptFull promptDigest'),...present('checks',rows(d.recheck?.checks,evidence))}:type==='seal-issued'?{...pick(d,'sealId purpose actualChoice'),signedBy:actor(d.signedBy),material:rows(d.material,m=>({...file(m),package:m.package,report:version(m.baseline)}))}:pick(d,'name objective entry from to outcome form partial')}))
  }
  if(['history-only','format-read-only'].includes(merged.status)&&merged.artifacts)out.artifacts=merged.artifacts.map(f=>({...file(f),...pick(f,'stage package reportRef')}))
  if(merged.wave)out.wave=typeof merged.wave==='string'?merged.wave:pick(merged.wave,'kind role round state')
  if(merged.intake)out.intake=pick(merged.intake,'issued confirmed')
  if(merged.transition&&object(merged.transition))out.transition=transition(merged.transition)
  if(merged.failures&&Array.isArray(merged.failures))out.failures=merged.failures.map(evidence)
  if(!cards.some(c=>c.kind==='human-gate')&&Object.hasOwn(merged,'seal'))out.seal=merged.seal?{...pick(merged.seal,'purpose actualChoice'),signedBy:actor(merged.seal.signedBy),acceptance:sealClaims(merged.seal,merged.acceptanceReports)}:null
  if(merged.signedBy)out.signedBy=actor(merged.signedBy)
  if(merged.transition&&typeof merged.transition==='object')out.transition={...transition(merged.transition),...present('edge',merged.transition.edge?pick(merged.transition.edge,'from to outcome'):undefined)}
  if(merged.request)out.request={...pick(merged.request,'requestId package replaces range purpose effect evidence'),baseline:evidence(merged.request.baseline)}
  if(merged.versions&&Array.isArray(merged.versions))out.versions=merged.versions.map(v=>({...pick(v,'source current stage digestAlgorithm digest at inCurrentManifest'),authority:authority(v.authority)}))
  if(merged.authority)out.authority=authority(merged.authority)
  if(merged.permissionCandidates)out.permissionCandidates=rows(merged.permissionCandidates,businessValue)
  if(merged.authorization&&!cards.length)out.authorization=pick(merged.authorization,'status code reason mode')
  if(merged.actionPlan)out.requestedAction=pick(merged.actionPlan,'action kind reason')
  if(merged.missingKeys)out.missingKeys=permissionSummary(merged.missingKeys)
  if(merged.suggestedItems)out.suggestedItems=merged.suggestedItems.map(r=>pick(r,'holder verb package role path kind outcome gate uses until effects fromDigest toDigest baselineVersion choices action field before after source mode sessionId form subjects purpose'))
  if(merged.writerSafety)out.writerSafety=writerSafety(merged.writerSafety)
  if(merged.files)out.files=rows(merged.files,f=>({...file(f),reportId:f.reportId,ver:f.ver}))
  if(merged.target)out.target=pick(merged.target,'status digest size mode resultMode reason')
  if(merged.blockedPackages)out.blockedPackages=merged.blockedPackages.map(r=>pick(r,'package ref dispatchKey reportVersion ver summary round reportId'))
  if(merged.inflight)out.inflight=unique(merged.inflight.map(r=>surface==='cli'&&command==='dispatch-plan'&&!r.hostControlled&&r.briefVersion===1&&r.promptFrozen?machineWave(r,{inflight:true}):inflightRow(r)))
  if(surface==='cli'&&command==='dispatch-plan')out.waves=(merged.waves??[]).filter(w=>!w.hostControlled&&w.briefVersion===1).map(machineWave)

  if(merged.dispatched)out.dispatched=merged.dispatched.map(inflightRow)
  if(merged.delegatedDecision)out.delegatedDecision=pick(merged.delegatedDecision,'decisionId status role sessionId messageId note')
  if(merged.recheck)out.recheck=memberEvidenceView({recheck:merged.recheck})
  if(merged.issues)out.issues=merged.issues.map(issue)
  if(merged.example)out.example=pick(merged.example,'id args bind description preconditions')
  if(merged.reasons&&!merged.issues?.length)out.reasons=merged.reasons.map(issue)
  // 只读结果的恢复文字是条件，不把写示例或下一步包装成查询结果。
  const receipt=result.receipt??base.receipt??{effect:'unknown',exit:{kind:'RECOVER',message:'操作结果未核定。'}}
  const blockers=unique([...(receipt.blockers??[]),...(merged.blockers??[])].map(b=>object(b)?issue(b):{message:String(b)})).filter(b=>!(out.issues??[]).some(x=>same(x,b))&&!(out.reasons??[]).some(x=>same(x,b))&&!cards.some(c=>(c.blockers??[]).some(x=>same(issue(x),b)))&&!(out.missingKeys&&b?.verb)&&!(out.blockedPackages??[]).some(x=>same(x,b)))
  out.receipt={effect:receipt.effect,disposition:receipt.exit?.kind??receipt.disposition??'STOP',blockers,...present('message',receipt.exit?.message??receipt.message)}
  if(['status','gate'].includes(command)&&merged.ok!==false){delete out.fix;delete out.nextAction;out.receipt.disposition='STOP'}
  if(!cards.length&&merged.question)out.question=merged.question
  if(out.accepted){delete out.manifest;delete out.note}
  return publicJson(out)
}
export const render=view=>JSON.stringify(view)
export function renderTerminal(view){return JSON.stringify(view,null,2)}

// 宿主仅据基础公共形状校验，不在 schema 中复制领域合同。
export const PUBLIC_OUTPUT_SCHEMA=Object.freeze({type:'object',properties:{viewVersion:{type:'integer'},ok:{type:'boolean'},accepted:{type:'boolean'},reportId:{type:'string'},ver:{type:'integer'},receipt:{type:'object',properties:{effect:{type:'string'},disposition:{type:'string'},blockers:{type:'array',items:{type:'object'}}}},pendingDecisions:{type:'array',items:{type:'object'}},staleDecisions:{type:'array',items:{type:'object'}},inflight:{type:'array',items:{type:'object'}},dispatched:{type:'array',items:{type:'object'}},issues:{type:'array',items:{type:'object'}},registered:{type:'array',items:{type:'object'}},code:{type:'string'},message:{type:'string'}}})