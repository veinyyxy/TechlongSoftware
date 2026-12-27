import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { hash } from './environment-cfn.mjs'
import { arn, checkRecoveryMaterials, loadPowerMaterials, readPowerStack, readRds, same, sorted } from './foundation-power-inventory.mjs'
import { assertTenantAliasProgress, checkImports, parkingTemplates, readEdge, rebindTenantListener, switchTenantAliases, transitionStack, verifyReleasedEdge } from './foundation-power-cfn.mjs'
import { estimatePower, inventory, liveService, setScaling, setSources, suspended, verifyHealth, waitEnis } from './foundation-power-runtime.mjs'
import { boundIdentity, createAwsRequest, isEntryPoint, platformOperationLockKey, readAwsIdentity, readPlatformJson, rejectedAwsWrite,
  requireState, writeNew } from '../platform-hosting-deploy-v1/permanent-cli.mjs'
import { lock, replaceJson } from '../platform-hosting-deploy-v1/prepare-foundation.mjs'
import { exchanges } from '../platform-hosting-deploy-v1/prepare-foundation-init.mjs'
import { readPauseReversal, retireUnusedPauseChanges } from './foundation-power-pause-recovery.mjs'

const schema='techlong/foundation-power/v1'
const sha=/^[a-f0-9]{64}$/
const writeOperations=new Set(['dynamodb:put-item','dynamodb:delete-item','cloudformation:create-change-set','cloudformation:execute-change-set',
  'cloudformation:delete-change-set',
  'ecs:update-service','rds:stop-db-instance','rds:start-db-instance','application-autoscaling:register-scalable-target',
  'scheduler:update-schedule','events:enable-rule','events:disable-rule','route53:change-resource-record-sets'])
const optional=async file=>{
  try { return await readPlatformJson(file) }
  catch(error) { if (error.message==='INPUT_OR_OUTPUT_PATH_MISSING') return null; throw error }
}
const shellPath=path=>"'"+path.replaceAll("'","''")+"'"
const cliNext=({operation,directory,profile,deep},apply)=>`npm.cmd run foundation:${operation} -- ${shellPath(directory)} --profile ${profile}${deep?' --deep':''}${apply?' --apply':''}`
const parkedTemplate=(parking,stack)=>parking.rows.find(row=>row.stackId===stack.stackId).template
const sHash = state=>state ? hash([state.cycle,state.status,state.mode,state.last ?? null,state.materialSha256,
  state.pendingApproval ?? null,state.actions ?? {},state.lockApproval]) : null

function lockIssue(row,key,state) {
  if(!row)return 'LOCK_ROW_ABSENT'
  if(row.operationKey?.S!==key)return 'LOCK_KEY_MISMATCH'
  if(row.owner?.S!==state?.cycle)return 'LOCK_CYCLE_MISMATCH'
  if(row.approval?.S!==state?.lockApproval)return 'LOCK_APPROVAL_MISMATCH'
  if(row.state?.S!=='ACTIVE')return 'LOCK_STATE_NOT_ACTIVE'
  return null
}

function powerCoordination(ddb,key,state) {
  const Key={operationKey:{S:key}}, owner={S:state.cycle}, approval={S:state.lockApproval}, active={S:'ACTIVE'}
  const owns=row=>!lockIssue(row,key,state)
  return {
    async acquire() {
      try {await ddb.call('put-item',{Item:{...Key,owner,approval,state:active},ConditionExpression:'attribute_not_exists(operationKey)'})}
      catch(error) {
        const current=await ddb.getItem(key)
        if(!owns(current)) {
          if(current || error.providerCode==='ConditionalCheckFailedException')throw Error('PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
          throw error
        }
      }
      requireState(owns(await ddb.getItem(key)),'POWER_COORDINATION_ACQUIRE_UNCONFIRMED')
    },
    async release() {
      const prior=await ddb.getItem(key)
      if(!prior)return
      requireState(owns(prior),'POWER_COORDINATION_LOCK_LOST')
      try {await ddb.call('delete-item',{Key,ConditionExpression:'#owner = :owner AND approval = :approval AND #state = :active',
        ExpressionAttributeNames:{'#owner':'owner','#state':'state'},ExpressionAttributeValues:{':owner':owner,':approval':approval,':active':active}})}
      catch(error) {if(await ddb.getItem(key))throw error}
      requireState(!await ddb.getItem(key),'POWER_COORDINATION_RELEASE_UNCONFIRMED')
    },
  }
}

function cliArgs(argv) {
  const [operation,...args]=argv
  const { values,positionals,tokens }=parseArgs({args,allowPositionals:true,tokens:true,
    options:{profile:{type:'string'},deep:{type:'boolean'},apply:{type:'boolean'},'offline-adapter':{type:'string'}}})
  requireState(['status','stop','start'].includes(operation) && positionals.length===1 &&
    tokens.filter(token=>token.kind==='option').length===Object.keys(values).length && /^[A-Za-z0-9_.-]+$/.test(values.profile ?? '') &&
    (!values.deep || operation==='stop') && (!values.apply || operation!=='status'), 'POWER_USAGE_STATUS_STOP_START_MATERIALS_PROFILE')
  return { operation,directory:resolve(positionals[0]),profile:values.profile,deep:!!values.deep,apply:!!values.apply,adapter:values['offline-adapter'] }
}

async function readTable(request, materials) {
  const {scope,target}=materials
  const {Table}=await request('dynamodb','describe-table',{TableName:scope.coordinationTable})
  requireState(Table?.TableArn===arn(scope,'dynamodb','table/'+scope.coordinationTable) && Table.TableId===target.coordinationTableId &&
    Table.TableStatus==='ACTIVE' && same(Table.KeySchema,[{AttributeName:'operationKey',KeyType:'HASH'}]),'POWER_COORDINATION_TABLE_BINDING')
}

function assertIdleInventory(observed) {
  requireState(observed.services.every(row=>row.stable && row.running===row.desired && row.pending===0), 'POWER_ECS_DEPLOYMENT_OR_TASK_IN_PROGRESS')
  requireState(['available','stopped'].includes(observed.rds.status), 'POWER_RDS_TRANSITION_IN_PROGRESS')
  requireState(observed.tasks.length===observed.services.reduce((sum,row)=>sum+row.running,0) && observed.tasks.every(row=>
    row.status==='RUNNING' && row.enis.length===1 && /^eni-[a-f0-9]{8,17}$/.test(row.enis[0])), 'POWER_ECS_TASK_OR_ENI_INVENTORY')
}

// Plain-text secrets are never written to the snapshot. Existing NoEcho
// values stay in AWS and are passed as UsePreviousValue on update.
function assertSnapshotSafe(observed) {
  const visit=value=>{
    if (!value || typeof value!=='object') return
    if (Array.isArray(value)) { value.forEach(visit); return }
    for (const [key,child] of Object.entries(value)) {
      const sensitive=/^(?:SecretString|MasterUserPassword|Password|PrivateKey|PasswordHash|Token|ClientSecret|AccessKeySecret)$/i
      requireState(!sensitive.test(key) || typeof child==='object' || typeof child==='string' && /^\{\{resolve:/.test(child),
        'POWER_SNAPSHOT_PLAINTEXT_SECRET_UNSUPPORTED')
      visit(child)
    }
    if (typeof value.Name==='string' && /(?:PASSWORD|SECRET_KEY|PRIVATE_KEY|ACCESS_TOKEN|DATABASE_URL)/i.test(value.Name)) {
      requireState(!Object.hasOwn(value,'Value') || value.Value==='', 'POWER_SNAPSHOT_PLAINTEXT_SECRET_UNSUPPORTED')
    }
  }
  for (const stack of observed.stacks) {
    visit(stack.template)
    requireState(!Object.values(stack.outputs).some(value=>typeof value==='string' && /(?:-----BEGIN .*PRIVATE KEY-----|postgres(?:ql)?:\/\/[^\s]*:)/i.test(value)),
      'POWER_SNAPSHOT_PRIVATE_OUTPUT_UNSUPPORTED')
  }
}

function assertParkedBindings(observed, base, mode, parking, {allowComputeDrift=false}={}) {
  requireState(mode==='deep' ? observed.services.length===0 && !observed.edge :
    observed.services.length===base.services.length && (allowComputeDrift || observed.services.every(row=>row.desired===0&&row.running===0&&row.pending===0)) && !!observed.edge,
  'POWER_PAUSED_COMPUTE_DRIFT')
  for (const stack of observed.stacks) {
    const original=base.stacks.find(row=>row.stackId===stack.stackId)
    const expected=mode==='deep'?parkedTemplate(parking,original):original.template
    requireState(same(stack.template,expected),'POWER_PAUSED_TEMPLATE_DRIFT')
    for (const [name,binding] of Object.entries(original.bindings)) if (expected.Resources[name])
      requireState(same(stack.bindings[name],binding),'POWER_PAUSED_RETAINED_RESOURCE_DRIFT')
  }
  requireState(same(observed.sources.map(({id,sha256,state})=>[id,sha256,state]),
    base.sources.map(({id,sha256})=>[id,sha256,'DISABLED'])),'POWER_PAUSED_RESTART_SOURCE_DRIFT')
  if(mode!=='deep') for(const row of observed.services) requireState(same(row.scale,suspended(base.services.find(s=>s.binding.id===row.binding.id).scale)),
    'POWER_PAUSED_SCALING_DRIFT')
}

function approvedActions(base, observed, operation, mode, currentMode, parking, aliases) {
  const stackOrder=base.stacks.map(row=>row.stackId)
  return { database:{ id:base.rds.binding.id, before:observed.rds.status,
    after:operation==='stop'?'stopped':base.rds.status }, services:base.services.map(row=>({
    serviceArn:row.binding.id, taskDefinition:row.binding.taskDefinition, desired:operation==='start'?row.desired:0,
    images:row.binding.taskPins.map(task=>task.image), scaling:operation==='stop'?suspended(row.scale):row.scale,
  })), sources:base.sources.map(row=>({resource:row.id, state:operation==='start'?row.state:'DISABLED'})),
  dns:mode==='deep'?aliases:[],
  cfn:mode==='deep' && (operation==='start'||currentMode!=='deep')?{
    stackOrder:operation==='stop'?[...stackOrder].reverse():stackOrder, exports:parking.exports,
    changes:base.stacks.map(row=>({stackId:row.stackId,templateSha256:hash(operation==='stop'?parkedTemplate(parking,row):row.template),
      action:operation==='stop'?'Remove':'Add', logicalIds:Object.keys(row.template.Resources).filter(id=>!parkedTemplate(parking,row).Resources[id])})),
  }:null }
}

function publicInventory(observed) {
  return {stacks:observed.stacks.map(({stackId,role,templateSha256})=>({stackId,role,templateSha256})),
    services:observed.services.map(({binding,desired,running,pending})=>({id:binding.id,domain:binding.domain,desired,running,pending})),
    rds:{...observed.rds, binding:{id:observed.rds.binding.id,resourceId:observed.rds.binding.resourceId}},
    alb:observed.edge && {id:observed.edge.id,dns:observed.edge.dns,zone:observed.edge.zone,listener:observed.edge.listener},
    retained:['RDS 数据、存储、备份及快照','S3 文件、ECR 镜像、Secrets、IAM、ACM、托管区','VPC、子网、安全组、Gateway 端点、协调表、CloudFront 及各栈'] }
}

function operationalShape(observed) {
  return { database:observed.rds.status, edge:observed.edge?.id ?? null,
    stacks:Object.fromEntries(observed.stacks.map(row=>[row.stackId,row.templateSha256])),
    services:Object.fromEntries(observed.services.map(({binding,desired,running,pending,scale})=>[binding.id,{desired,running,pending,scale}])),
    sources:Object.fromEntries(observed.sources.map(({id,state,sha256})=>[id,{state,sha256}])) }
}

function drift(observed, base, state) {
  const actual=operationalShape(observed)
  if (!state || !base) return { actual, expected:null, differences:[] }
  const restored=['RESTORED','RESTORING'].includes(state.status)
  const deep=state.mode==='deep' && !restored
  const expected={ database:restored?base.rds.status:'stopped', edge:deep?null:state.restoredBindings?.elb?.id ?? base.edge?.id ?? null,
    stacks:state.status==='RESTORED' && state.restoredBindings?.templates ||
      Object.fromEntries((deep?parkingTemplates(base).rows:base.stacks).map(row=>[row.stackId,hash(row.template)])),
    services:deep?{}:Object.fromEntries(base.services.map(({binding,desired,scale})=>[binding.id,
      {desired:restored?desired:0,running:restored?desired:0,pending:0,scale:restored?scale:suspended(scale)}])),
    sources:Object.fromEntries(base.sources.map(({id,sha256,state})=>[id,{state:restored?state:'DISABLED',sha256}])) }
  const differences=Object.keys(expected).filter(key=>!same(actual[key],expected[key]))
  return { actual,expected,differences }
}

export async function foundationPower(argv) {
  const args=cliArgs(argv)
  const {operation,directory,profile}=args
  const materials=await loadPowerMaterials(directory), {scope,target}=materials
  const adapter=await (args.adapter && import(pathToFileURL(resolve(args.adapter)).href))
  const offline=adapter && await adapter.createFoundationPowerOffline({materials,profile,directory})
  requireState(!adapter||typeof offline?.request==='function' && typeof offline?.health==='function','POWER_OFFLINE_ADAPTER_REQUIRED')
  // These settings affect AWS CLI children of this independent entry only.
  process.env.AWS_CLI_OUTPUT_ENCODING='UTF-8'
  process.env.AWS_CLI_FILE_ENCODING='UTF-8'
  const transport=offline?.request ?? createAwsRequest({region:scope.region,profile})
  const globalAudit=offline?.request ?? createAwsRequest({region:'us-east-1',profile})
  const request=(service,action,input={})=>{
    requireState(/^(?:list|describe|get)-/.test(action) && action!=='get-secret-value' || service==='cloudtrail' && action==='lookup-events' ||
      args.apply && writeOperations.has(`${service}:${action}`),'POWER_AWS_OPERATION_OUTSIDE_SCOPE')
    return (service==='cloudtrail'?globalAudit:transport)(service,action,input)
  }
  const now=offline?.now ?? Date.now, sleep=offline?.sleep ?? (ms=>new Promise(resolve=>setTimeout(resolve,ms)))
  const health=offline?.health ?? (async url=>{
    try {
      const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(10_000)})
      await response.body?.cancel();return response.status
    } catch { return 0 }
  })
  const execution=adapter ? {profile,offlineSha256:hash(await readFile(resolve(args.adapter),'utf8'))} : {profile}
  requireState(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0','POWER_TLS_REQUIRED')
  const identity=boundIdentity(scope,await readAwsIdentity(request))
  const root=join(directory,'power'), file=join(root,'state.json')
  if (operation!=='status') await mkdir(root,{recursive:true})
  const releaseLocal=operation==='status'?async()=>{}:await lock(root)
  try {
    let state=await optional(file)
    const effective=state && state.status!=='RESTORED'
    if (state) requireState(state.schema===schema && /^[a-f0-9-]{36}$/.test(state.cycle) && same(state.scope,scope) &&
      (!effective || state.materialSha256===materials.materialSha256 && same(state.execution,execution)), 'POWER_STATE_SCOPE_CHANGED')
    const baseFile=state && join(root,'snapshots',state.cycle+'.json')
    const snapshot=state && state.materialSha256===materials.materialSha256 && await readPlatformJson(baseFile)
    const previous=effective && snapshot
    if(snapshot) requireState(hash(snapshot)===state.snapshotSha256, 'POWER_SNAPSHOT_HASH_MISMATCH')
    const pending=effective && ['PAUSING','RESTORING'].includes(state.status)
    const reversing=state?.status==='PAUSING' && operation==='start'
    const resuming=pending && !reversing
    const mode=operation==='stop'?(args.deep||effective && state.mode==='deep'?'deep':'ordinary'):state?.mode ?? 'ordinary'
    await readTable(request,materials)
    const ddb=exchanges(request,scope.coordinationTable), key=platformOperationLockKey(scope)
    const held=await ddb.getItem(key)
    const owns=row=>!lockIssue(row,key,state)
    const releasePending=state?.status==='RESTORED' && owns(held)
    const coordinationReason=releasePending?'LOCK_RELEASE_PENDING':effective || held ? lockIssue(held,key,state) : null
    const coordinationOutcome=releasePending?'RESTORE_LOCK_RELEASE_PENDING':coordinationReason?(held?'COORDINATION_CONFLICT':'PAUSE_LOCK_MISSING'):null
    const pendingRepair=resuming && !held
    const repairCompletedPause=state?.status==='PAUSED' && operation==='stop' && !held
    const lockOnly=pendingRepair || repairCompletedPause
    if (operation==='status') {
      const resume=state?.status==='RESTORING' || releasePending
      const recommendation=cliNext({...args,operation:resume?'start':'stop',deep:mode==='deep' && !resume},releasePending || pending && !coordinationReason)
      try {
        const current=await inventory(request,materials,snapshot||undefined,mode==='deep',{status:true,partial:pending,
          priorAliases:state?.restoredBindings?.aliases ?? state?.dnsAliases,dnsActions:state?.status==='RESTORING'?state.actions:undefined})
        const report=drift(current,snapshot,state)
        const restart=state?.status==='PAUSED' && current.rds.status==='available'
        const edgeDrift=/^(?:LoadBalancerNotFound|POWER_(?:UNMANAGED_ALB_PRESENT|ALB_PHYSICAL_BINDING|UNREVIEWED_ALB_LISTENER|LISTENER_.*DRIFT|EXTERNAL_.*|DNS_ALIAS_MISSING_OR_CHANGED))$/
        const outcome=current.edgeError?(edgeDrift.test(current.edgeError)?'EXTERNAL_DRIFT':'LIVE_STATE_UNCONFIRMED'):
          pending?(state.status==='RESTORING'?'PARTIALLY_RESTORED':'PARTIALLY_PAUSED'):
            restart && report.differences.length===1?'RDS_RESTARTED_WHILE_PAUSED':report.differences.length?'EXTERNAL_DRIFT':
              snapshot?state.status:'RUNNING_OR_MANUAL_STATE'
        const cost=estimatePower(scope.region,current,snapshot||current,now())
        if(current.edgeError) {
          cost.current.alb='UNCONFIRMED';cost.current.estimatedAlbIpv4=null
          if(cost.estimated)cost.estimated.current=null
        }
        return {outcome:coordinationOutcome??outcome,mode,historicalState:state?.status ?? null,pendingApproval:state?.pendingApproval,
          coordination:owns(held)?'HELD':held?'BUSY':'FREE',coordinationReason,
          ...report,differences:[...report.differences,...(current.edgeError?[current.edgeError]:[]),...(coordinationReason?[coordinationReason]:[])],
          rdsRestartedWhilePaused:restart,...publicInventory(current),cost,next:recommendation,
          ...(state?.status==='PAUSING' && {recoveryPreview:cliNext({...args,operation:'start',deep:false},false)})}
      } catch(error) {
        return {outcome:coordinationOutcome??'LIVE_STATE_UNCONFIRMED',historicalState:state?.status ?? null,mode,actual:null,expected:state?.status ?? null,
          differences:[safeCode(error),...(coordinationReason?[coordinationReason]:[])],coordinationReason,
          coordination:owns(held)?'HELD':held?'BUSY':'FREE',next:recommendation}
      }
    }
    requireState(!held || owns(held), 'PLATFORM_OPERATION_IN_PROGRESS_OR_UNRESOLVED')
    requireState(operation!=='start' || effective || state?.status==='RESTORED', 'POWER_NO_PAUSE_SNAPSHOT')
    requireState(operation!=='stop' || state?.status!=='RESTORING','POWER_PAUSE_SUPERSEDED_BY_RESTORE')
    if (!args.apply && resuming && !pendingRepair) throw Object.assign(Error('POWER_PENDING_USE_SAME_APPLY'),{powerNext:cliNext({...args,
      operation:state.status==='RESTORING'?'start':'stop',deep:state.status==='PAUSING' && state.mode==='deep'},true)})
    if(operation==='start' && effective && !held && !reversing && !pendingRepair)
      throw Object.assign(Error('POWER_PAUSE_LOCK_MISSING_REPREVIEW_STOP'),{powerNext:cliNext({...args,operation:'stop',deep:mode==='deep'},false)})
    requireState(!repairCompletedPause || mode===state.mode,'POWER_LOCK_REPAIR_MODE_MISMATCH')
    const planFile=join(root,pendingRepair?`${operation}-lock.plan.json`:`${operation}.plan.json`)
    const saved=args.apply?await optional(planFile):null
    requireState(!args.apply || saved,lockOnly?'POWER_PAUSE_LOCK_MISSING_REPREVIEW':'POWER_PREVIEW_REQUIRED')
    requireState(operation!=='stop' || !saved || saved.approval!==state?.cancelledPauseApproval,'POWER_PAUSE_SUPERSEDED_BY_RESTORE')
    let observed
    if (!resuming || pendingRepair) observed=await inventory(request,materials,effective || operation==='start'?snapshot||undefined:undefined,mode==='deep',
      {partial:pending,priorAliases:state?.restoredBindings?.aliases ?? state?.dnsAliases,dnsActions:state?.status==='RESTORING'?state.actions:undefined})
    if(saved) requireState(saved.approval===hash(saved.plan) && saved.plan.schema===schema && saved.plan.operation===operation &&
      same(saved.plan.execution,execution) && same(saved.plan.identity,identity) && saved.plan.materialSha256===materials.materialSha256 &&
      saved.plan.mode===mode && sha.test(saved.plan.snapshotSha256), 'POWER_APPROVAL_BINDING_MISMATCH')
    if(args.apply && lockOnly)requireState(saved.plan.lockOnly===true,'POWER_PAUSE_LOCK_MISSING_REPREVIEW')
    if (saved && state?.last===saved.approval) {
      const report=drift(observed,snapshot,state)
      requireState(snapshot && !report.differences.length,'POWER_COMPLETED_STATE_DRIFT_REPREVIEW')
      if(state.status==='RESTORED') await verifyHealth(request,health,observed,snapshot,async (probe,code)=>{
        requireState(await probe(),code)
      })
      if(state.status==='PAUSED')requireState(owns(await ddb.getItem(key)),'POWER_COORDINATION_LOCK_LOST')
      if(held && state.status==='RESTORED') {
        await powerCoordination(ddb,key,state).release()
        await writeNew(join(root,'evidence',`${saved.approval}-${randomUUID()}-coordination.json`),
          {approval:saved.approval,cycle:state.cycle,lockApproval:state.lockApproval,coordination:'RELEASED'})
      }
      return {outcome:state.status,writes:0,approval:saved.approval,mode:state.mode,
        coordination:state.status==='RESTORED'?'RELEASED':'HELD'}
    }
    if(!args.apply && operation==='start' && !effective) {
      requireState(snapshot && !drift(observed,snapshot,state).differences.length,'POWER_RESTORED_BASELINE_DRIFT')
      return {outcome:'RESTORED',writes:0,mode:state.mode,...publicInventory(observed)}
    }
    const base=previous || observed
    requireState(mode!=='deep' || !target.firstOpen,'POWER_DEEP_FIRST_OPEN_IMMUTABLE_ENDPOINT_REVIEW_REQUIRED')
    const parking=mode==='deep' ? parkingTemplates(base) : null
    const dnsAliases=pending ? state.dnsAliases ?? [] : observed?.edge?.aliases.filter(row=>row.externalOwner) ?? state?.dnsAliases ?? []
    const reversal=reversing?await readPauseReversal(request,materials,base,state,observed,parking,
      state.before ?? (!state.originMode ? operationalShape(base):null)):null
    if(reversing)assertIdleInventory(observed)
    if(!pending){
      assertIdleInventory(observed)
      if(effective) {
        const originalParking=state.mode==='deep' ? parking : null
        assertParkedBindings(observed,base,state.mode,originalParking,{allowComputeDrift:operation==='stop' && state.mode==='ordinary'})
      }
      if (mode==='deep' && observed.edge) await checkImports(request,parking,observed.stacks)
      assertSnapshotSafe(base)
    }
    if(repairCompletedPause)requireState(!drift(observed,base,state).differences.length,'POWER_LOCK_REPAIR_PAUSE_DRIFT')
    const actionsForPlan=()=>{
      if(lockOnly)return {coordination:'REACQUIRE_MISSING_LOCK',cycle:state.cycle,lockApproval:state.lockApproval}
      const actions=approvedActions(base,observed,operation,mode,effective?state.mode:null,parking,dnsAliases)
      if(!reversal)return actions
      return {...actions,database:{...actions.database,writeRequired:observed.rds.status!==base.rds.status},
        services:actions.services.filter(row=>{
          const live=observed.services.find(service=>service.binding.id===row.serviceArn)
          return !live || live.desired!==row.desired || !same(live.scale,row.scaling)
        }),
        sources:actions.sources.filter(row=>observed.sources.find(source=>source.id===row.resource)?.state!==row.state),dns:reversal.aliases,
        ...(actions.cfn && {cfn:{...actions.cfn,stackOrder:reversal.stacks,changes:actions.cfn.changes.filter(row=>reversal.stacks.includes(row.stackId))}}),
        unusedChangeSets:reversal.unusedChangeSets}
    }
    if (!args.apply) {
      const recoveryMaterials=lockOnly?undefined:await checkRecoveryMaterials(request,materials,base,now())
      const noOp=!lockOnly && operation==='stop' && effective && state.mode===mode && observed.rds.status==='stopped' && observed.tasks.length===0
      const plan={ schema,operation,mode,execution,identity,scope,materialSha256:materials.materialSha256,
        snapshotSha256:hash(base),beforeSha256:hash(observed),stateSha256:sHash(state),createdAt:now(),noOp,
        actions:actionsForPlan(),dnsAliases,...(lockOnly&&{lockOnly}),...(reversal&&{reversal,acquireMissingLock:!held}) }
      const approval=hash(plan)
      await mkdir(join(root,'evidence'),{recursive:true})
      await writeNew(join(root,'evidence',`${approval}-plan.json`),{approval,plan}).catch(error=>{if(error.code!=='EEXIST')throw error})
      await replaceJson(planFile,{approval,plan})
      return {outcome:lockOnly?'POWER_LOCK_REPAIR_PREVIEW':noOp?'PAUSED_ALREADY':'POWER_PREVIEW',approval,mode,preview:plan.actions,recoveryMaterials,...publicInventory(observed),
        cost:estimatePower(scope.region,observed,base,now()),next:cliNext(args,true)}
    }
    const { approval,plan }=saved
    if(resuming && !pendingRepair) requireState(state.pendingApproval===approval && state.snapshotSha256===plan.snapshotSha256,'POWER_PENDING_APPROVAL_MISMATCH')
    else {
      const origin=state
      requireState(sHash(state)===plan.stateSha256 && hash(observed)===plan.beforeSha256 && hash(base)===plan.snapshotSha256 &&
        same(plan.actions,actionsForPlan()) && same(plan.dnsAliases,dnsAliases) && same(plan.reversal,reversal) &&
        (!reversal || plan.acquireMissingLock===!held),'POWER_OBSERVATION_CHANGED_REPREVIEW')
      if(plan.noOp) {
        requireState(owns(await ddb.getItem(key)),'POWER_COORDINATION_LOCK_LOST')
        return {outcome:'PAUSED',writes:0,approval,mode}
      }
      if(!lockOnly && !effective) {
        requireState(operation==='stop','POWER_NO_PAUSE_SNAPSHOT')
        const cycle=randomUUID()
        await mkdir(join(root,'snapshots'),{recursive:true})
        await writeNew(join(root,'snapshots',cycle+'.json'),base)
        state={schema,cycle,scope,execution,materialSha256:materials.materialSha256,snapshotSha256:hash(base),lockApproval:approval,mode}
      }
      const {origin:priorOrigin,before:priorBefore,...originState}=origin ?? {}
      if(!lockOnly) {
        state={...state,origin:origin?originState:null,before:operationalShape(observed),originMode:effective?state.mode:null,
          dnsAliases:plan.dnsAliases,mode,status:operation==='start'?'RESTORING':'PAUSING',pendingApproval:approval,actions:{},
          ...(reversal&&{cancelledPauseApproval:reversal.pauseApproval, reversal})}
        await replaceJson(file,state)
      }
    }
    const cloudLock=powerCoordination(ddb,key,state)
    const save=()=>replaceJson(file,state)
    let writes=0
    const wait=async (probe,code)=>{
      const end=now()+20*60_000
      for (;;) {
        const result=await probe()
        if(result) return result
        requireState(now()<end,code)
        await sleep(10_000)
      }
    }
    const unknown=error=>!rejectedAwsWrite(error) && (error.message==='AWS_REQUEST_UNCONFIRMED'||error.providerCode==='RequestTimeout')
    const attempted=action=>action && action.status!=='REJECTED'
    const partial=(extra={})=>({partial:true,priorAliases:state.dnsAliases,dnsActions:operation==='start'?state.actions:undefined,...extra})
    const tenantOverrides=(tenant,edge)=>Object.fromEntries(Object.entries({HttpsListenerArn:edge?.listener,
      AlbDnsName:edge?.dns,AlbCanonicalHostedZoneId:edge?.zone}).filter(([key,value])=>tenant.parameterKeys.includes(key)&&value))
    const verifyContinuation=async(expectedPlan=plan)=>{
      const current=await wait(async()=>{
        try {return await inventory(request,materials,base,mode==='deep',partial())}
        catch(error) {if(error.message==='STACK_NOT_READY_INSPECT' && Object.values(state.actions).some(row=>row.action==='execute-change-set' && attempted(row)))return false;throw error}
      },'POWER_STACK_WAIT')
      if(!Object.values(state.actions).some(attempted)) {
        requireState(hash(current)===expectedPlan.beforeSha256,'POWER_OBSERVATION_CHANGED_BEFORE_WRITE')
        return current
      }
      const before=state.before ?? (operation==='stop' && !state.originMode ? operationalShape(base):null)
      requireState(before,'POWER_LEGACY_PENDING_READBACK_REQUIRED')
      if(current.stacks[0].templateSha256===before.stacks[current.stacks[0].stackId])
        requireState((current.edge?.id??null)===before.edge,'POWER_CONTINUATION_ALB_DRIFT')
      for(const stack of current.stacks) {
        const original=base.stacks.find(row=>row.stackId===stack.stackId)
        const changed=stack.templateSha256!==before.stacks[stack.stackId]
        if(changed) {
          requireState(mode==='deep' && attempted(state.actions[`${operation}-${stack.stackId}-execute`]),'POWER_CONTINUATION_STACK_DRIFT')
          const goal=operation==='start'?original.role==='tenant'?rebindTenantListener(original.template,original,tenantOverrides(original,current.edge)):original.template:
            parkedTemplate(parking,original)
          requireState(same(stack.template,goal),
            'POWER_CONTINUATION_STACK_DRIFT')
        }
        for(const [key,value] of Object.entries(original.bindings)) if(stack.template.Resources[key] &&
          !['AWS::ECS::Service','AWS::ElasticLoadBalancingV2::LoadBalancer','AWS::ElasticLoadBalancingV2::Listener',
            'AWS::ElasticLoadBalancingV2::ListenerRule','AWS::Route53::RecordSet'].includes(value.type)) {
          requireState(same(value,stack.bindings[key]),'POWER_CONTINUATION_RETAINED_BINDING_DRIFT')
        }
      }
      for(const row of current.services) {
        const prior=before.services[row.binding.id], original=base.services.find(s=>s.binding.id===row.binding.id)
        const stackChanged=current.stacks.find(s=>s.stackId===row.binding.stackId).templateSha256!==before.stacks[row.binding.stackId]
        const desired=operation==='stop'?0:original.desired
        const action=state.actions['service-'+row.binding.id]
        requireState(action?.status==='VERIFIED'?row.desired===desired:row.desired===prior?.desired || row.desired===desired &&
          (attempted(action) || stackChanged),'POWER_CONTINUATION_SERVICE_COUNT_DRIFT')
        requireState(same(row.scale,prior?.scale) || attempted(state.actions['scaling-'+original.scale?.ResourceId]) &&
          same(row.scale,operation==='stop'?suspended(original.scale):original.scale) || !prior && stackChanged && (same(row.scale,null)||same(row.scale,suspended(original.scale))),
        'POWER_CONTINUATION_SCALING_DRIFT')
      }
      requireState(current.sources.length===Object.keys(before.sources).length && current.sources.every(row=>{
        const old=before.sources[row.id], original=base.sources.find(source=>source.id===row.id)
        return old?.sha256===row.sha256 && (old.state===row.state || attempted(state.actions['source-'+row.id]) &&
          row.state===(operation==='stop'?'DISABLED':original.state))
      }),'POWER_CONTINUATION_SOURCE_DRIFT')
      const db=operation==='stop'?'stopped':base.rds.status
      const dbAction=state.actions['rds-'+db]
      requireState(dbAction?.status==='VERIFIED'?current.rds.status===db:current.rds.status===before.database || attempted(dbAction) &&
        [db,db==='stopped'?'stopping':'starting'].includes(current.rds.status),'POWER_CONTINUATION_RDS_DRIFT')
      await assertTenantAliasProgress(request,state.reversal?.aliases??state.dnsAliases??[],current.edge,operation==='stop',state.actions)
      if(current.edge && parking) await checkImports(request,parking,current.stacks)
      return current
    }
    const record=async(key,service,action,input)=>{
      await verifyContinuation()
      requireState(owns(await ddb.getItem(platformOperationLockKey(scope))),'POWER_COORDINATION_LOCK_LOST')
      const old=state.actions[key], inputSha256=hash(input)
      requireState(!old || old.inputSha256===inputSha256 && old.status==='REJECTED','POWER_WRITE_ALREADY_ATTEMPTED')
      const row={service,action,inputSha256,status:'SUBMITTED',at:new Date(now()).toISOString()}
      state.actions[key]=row
      await save()
      writes++
      try {
        const result=await request(service,action,input)
        if(service==='route53' && /^\/change\/[A-Z0-9]+$/.test(result.ChangeInfo?.Id))row.changeId=result.ChangeInfo.Id
        row.status='ACK';await save();return result
      }
      catch(error){row.status=rejectedAwsWrite(error)?'REJECTED':'UNCONFIRMED';await save();throw error}
    }
    const markVerified=async key=>{
      if(attempted(state.actions[key]) && state.actions[key].status!=='VERIFIED') {
        state.actions[key].status='VERIFIED'
        await save()
      }
    }
    const step=async(key,service,action,input,confirmed)=>{
      const verified=async()=>{
        if(!await confirmed())return false
        const changeId=state.actions[key]?.changeId
        if(!changeId)return true
        const {ChangeInfo}=await request('route53','get-change',{Id:changeId})
        requireState(ChangeInfo?.Id===changeId && ['PENDING','INSYNC'].includes(ChangeInfo.Status),'POWER_DNS_CHANGE_IDENTITY')
        return ChangeInfo.Status==='INSYNC'
      }
      if(await verified()) {await markVerified(key);return}
      if(!state.actions[key] || state.actions[key].status==='REJECTED') {
        try{await record(key,service,action,input)}catch(error){if(!unknown(error))throw error}
      }
      await wait(verified,'POWER_WRITE_READBACK_UNCONFIRMED')
      await markVerified(key)
    }
    const switchRds=async desired=>{
      const observedDb=await readRds(request,materials,base.stacks[0],base.rds)
      if(observedDb.status===desired)return observedDb
      const targetTransition=desired==='stopped'?'stopping':'starting'
      const opposite=desired==='stopped'?'available':'stopped'
      requireState([targetTransition,opposite].includes(observedDb.status),'POWER_UNEXPECTED_RDS_STATE')
      if(observedDb.status!==targetTransition) await step('rds-'+desired,'rds',desired==='stopped'?'stop-db-instance':'start-db-instance',
        {DBInstanceIdentifier:base.rds.binding.id},async()=> (await readRds(request,materials,base.stacks[0],base.rds)).status===desired)
      return wait(async()=>{
        const db=await readRds(request,materials,base.stacks[0],base.rds)
        return db.status===desired && db
      },'POWER_RDS_STATE_NOT_CONFIRMED')
    }
    const switchServices=async(stop)=>{
      for(const row of base.services){
        const { binding,desired }=row, targetCount=stop?0:desired
        const verifyCount=async()=>{
          const live=await liveService(request,binding)
          requireState([0,desired,state.before?.services[binding.id]?.desired].includes(live.desired),'POWER_SERVICE_COUNT_DRIFT')
          return live.desired===targetCount
        }
        await step('service-'+binding.id,'ecs','update-service',{cluster:binding.cluster,service:binding.id,desiredCount:targetCount},verifyCount)
        await wait(async()=>{
          const s=await liveService(request,binding)
          return s.desired===targetCount && s.running===targetCount && s.pending===0 && s.stable
        },'POWER_SERVICE_NOT_STABLE')
      }
    }
    const stackStep=async(original,from,to,overrides)=>{
      const key=operation+'-'+original.stackId
      await transitionStack({request,io:{approval,wait,unknown},record,key,materials,original,from,to,overrides})
      await markVerified(key+'-execute')
    }
    const [platform,cell,...tenants]=base.stacks
    if(lockOnly) {
      let verifyLockScope
      if(pendingRepair) {
        const prior=await readPlatformJson(join(root,'evidence',state.pendingApproval+'-plan.json'))
        requireState(prior.approval===state.pendingApproval && hash(prior.plan)===prior.approval,'POWER_PENDING_APPROVAL_MISMATCH')
        verifyLockScope=async()=>requireState(hash(await verifyContinuation(prior.plan))===plan.beforeSha256,'POWER_OBSERVATION_CHANGED_BEFORE_WRITE')
      } else {
        verifyLockScope=async()=>{
          const fresh=await inventory(request,materials,base,mode==='deep',{priorAliases:state.dnsAliases})
          requireState(hash(fresh)===plan.beforeSha256 && !drift(fresh,base,state).differences.length,'POWER_LOCK_REPAIR_PAUSE_DRIFT')
        }
      }
      await verifyLockScope()
      await cloudLock.acquire()
      try {
        await verifyLockScope()
        requireState(owns(await ddb.getItem(key)),'POWER_COORDINATION_LOCK_LOST')
      } catch(error) {
        if(owns(await ddb.getItem(key)))await cloudLock.release()
        throw error
      }
      const outcome='PAUSE_LOCK_REPAIRED'
      const result={outcome,mode,approval,writes:0,coordination:'HELD',lockWrites:1,cycle:state.cycle,lockApproval:state.lockApproval,
        ...(pendingRepair && {pendingApproval:state.pendingApproval,next:cliNext(args,true)})}
      await writeNew(join(root,'evidence',`${approval}-${randomUUID()}-receipt.json`),result)
      if(!pendingRepair) {state.last=approval;await save()}
      return result
    }
    try {
      const recoveryMaterials=await checkRecoveryMaterials(request,materials,base,now())
      await verifyContinuation()
      const currentLock=await ddb.getItem(key)
      if(!owns(currentLock)) {
        requireState(!currentLock && ((!effective && operation==='stop') || reversing && plan.acquireMissingLock),
          'POWER_COORDINATION_LOCK_LOST')
        await cloudLock.acquire()
        await verifyContinuation()
      }
      if(operation==='stop') {
        await setSources(request,base.sources,true,step)
        if(state.originMode!=='deep') {
          const stackUpdateStarted=Object.values(state.actions).some(row=>row.service==='cloudformation')
          if(!stackUpdateStarted) {
            await setScaling(request,base.services,true,step)
            await switchServices(true)
            const drained=await inventory(request,materials,base,mode==='deep',partial())
            requireState(drained.tasks.length===0 && drained.services.every(row=>row.desired===0&&row.running===0&&row.pending===0),
              'POWER_ECS_DRAIN_READBACK')
          }
          const ids=sorted(new Set([...(observed?.tasks ?? []),...base.tasks].flatMap(row=>row.enis)))
          await waitEnis(request,ids,wait)
          if(mode==='deep') {
            await switchTenantAliases(request,{aliases:state.dnsAliases},null,true,step)
            for(const tenant of [...tenants].reverse()) await stackStep(tenant,tenant.template,parkedTemplate(parking,tenant))
            await stackStep(cell,cell.template,parkedTemplate(parking,cell))
            if(!state.actions['stop-'+platform.stackId+'-execute']) {
              await checkImports(request,parking,base.stacks,true)
              await readEdge(request,[platform,cell],materials,{allZones:true,partial:true})
            }
            await stackStep(platform,platform.template,parkedTemplate(parking,platform))
            await wait(()=>verifyReleasedEdge(request,base.edge,target.network.vpcId),'POWER_ALB_OR_IPV4_RELEASE_PENDING')
          }
        }
        const drained=await inventory(request,materials,base,mode==='deep')
        assertParkedBindings(drained,base,mode,parking)
        requireState(drained.tasks.length===0,'POWER_ECS_NOT_DRAINED_BEFORE_DB_STOP')
        const db=await switchRds('stopped')
        const final=await inventory(request,materials,base,mode==='deep')
        assertParkedBindings(final,base,mode,parking)
        requireState(final.tasks.length===0 && final.rds.status==='stopped','POWER_PAUSE_INDEPENDENT_READBACK')
        state.status='PAUSED'
        state.stopped={observedAt:new Date(now()).toISOString(),automaticRestartAt:db.automaticRestartAt}
      } else {
        if(state.reversal) await retireUnusedPauseChanges(request,state.reversal.unusedChangeSets,state.before,step)
        await switchRds(base.rds.status)
        if(mode==='deep') {
          const restoreStack=stack=>!state.reversal || state.reversal.stacks.includes(stack.stackId)
          if(restoreStack(platform))await stackStep(platform,parkedTemplate(parking,platform),platform.template)
          const live=await readPowerStack(request,platform.stackId,'platform',materials)
          if(restoreStack(cell))await stackStep(cell,parkedTemplate(parking,cell),cell.template)
          const edge={listener:live.outputs.FirstOpenSharedHttpsListenerArn,dns:live.outputs.FirstOpenSharedAlbDnsName,
            zone:live.outputs.FirstOpenSharedAlbCanonicalHostedZoneId}
          for(const tenant of tenants.filter(restoreStack)) {
            const overrides=tenantOverrides(tenant,edge)
            await stackStep(tenant,parkedTemplate(parking,tenant),rebindTenantListener(tenant.template,tenant,overrides),overrides)
          }
          await switchTenantAliases(request,{aliases:state.reversal?.aliases??state.dnsAliases},edge,false,step)
        }
        await switchServices(false)
        const final=await inventory(request,materials,base,mode==='deep',partial({partial:false}))
        requireState(final.rds.status===base.rds.status && final.stacks.every(row=>{
          const original=base.stacks.find(s=>s.stackId===row.stackId)
          return same(row.template,mode==='deep'&&row.role==='tenant'?rebindTenantListener(original.template,original,tenantOverrides(original,final.edge)):original.template)
        }),
          'POWER_RESTORE_BINDING_UNCONFIRMED')
        if(mode==='deep') {
          await checkImports(request,parking,final.stacks)
          const rebound=final.stacks[0]
          for(const stack of final.stacks.slice(1)) {
            if(stack.parameters.HttpsListenerArn) requireState(stack.parameters.HttpsListenerArn===final.edge.listener,'POWER_RESTORED_TENANT_LISTENER_DRIFT')
            for(const [key,output] of Object.entries(stack.template.Outputs ?? {})) {
              const name=output.Value?.['Fn::ImportValue']
              if(!parking.exports.includes(name)) continue
              const original=Object.entries(rebound.template.Outputs).find(([,row])=>row.Export?.Name===name)
              requireState(original&&stack.outputs[key]===rebound.outputs[original[0]],'POWER_RESTORED_CROSS_STACK_VALUE_DRIFT')
            }
          }
        }
        await verifyHealth(request,health,final,base,wait)
        await setScaling(request,base.services,false,step)
        await setSources(request,base.sources,false,step)
        const independent=await inventory(request,materials,base,mode==='deep',partial({partial:false}))
        requireState(same(independent.sources,base.sources) && independent.services.every(row=>{
          const old=base.services.find(item=>item.binding.id===row.binding.id)
          return old && same(row.scale,old.scale) && row.desired===old.desired
        }),'POWER_RESTORE_SETTINGS_UNCONFIRMED')
        state.restoredBindings={stackIds:independent.stacks.map(row=>row.stackId),elb:publicInventory(independent).alb,
          services:independent.services.map(row=>row.binding),aliases:independent.edge?.aliases,
          templates:Object.fromEntries(independent.stacks.map(row=>[row.stackId,row.templateSha256]))}
        state.status='RESTORED'
      }
      if(state.status==='PAUSED')requireState(owns(await ddb.getItem(key)),'POWER_COORDINATION_LOCK_LOST')
      const result={outcome:state.status,mode:state.mode,approval,writes,stopped:state.stopped,bindings:state.restoredBindings,recoveryMaterials,
        ...(state.reversal&&{cancelledPauseApproval:state.reversal.pauseApproval}),
        resourcesVerified:true,automaticCleanup:false,actions:state.actions}
      await mkdir(join(root,'evidence'),{recursive:true})
      await writeNew(join(root,'evidence',`${approval}-${randomUUID()}-receipt.json`),result)
      await replaceJson(join(root,`${operation}.receipt.json`),result)
      state.last=approval
      state.pendingApproval=null
      await save()
      if(state.status==='RESTORED') {
        await cloudLock.release()
        await writeNew(join(root,'evidence',`${approval}-${randomUUID()}-coordination.json`),
          {approval,cycle:state.cycle,lockApproval:state.lockApproval,coordination:'RELEASED'})
      }
      return {...result,coordination:state.status==='RESTORED'?'RELEASED':'HELD'}
    } catch(error) {
      await mkdir(join(root,'evidence'),{recursive:true})
      const receipt=join(root,'evidence',`${approval}-${randomUUID()}-stopped.json`)
      await writeNew(receipt,{approval,mode,writes,actions:state.actions,code:safeCode(error)})
      error.powerReceipt=receipt
      if(!state.reversal && !Object.values(state.actions).some(attempted)) {
        try {
          const liveLock=await ddb.getItem(key)
          if(owns(liveLock) && state.origin?.status!=='PAUSED') await cloudLock.release()
          if(state.origin) await replaceJson(file,state.origin)
          else await unlink(file)
          error.powerNext=cliNext(args,false)
        } catch {error.powerNext=cliNext(args,true)}
      } else error.powerNext=cliNext(args,true)
      throw error
    }
  } finally { await releaseLocal() }
}

const safeCode=error=>/^[A-Za-z0-9_.:,/@+=-]{1,600}$/.test(error.message)?error.message:'POWER_LOCAL_OR_UNCONFIRMED_ERROR'
if(isEntryPoint(import.meta.url)) {
  try{console.log(JSON.stringify(await foundationPower(process.argv.slice(2)),null,2))}
  catch(error){let next=error.powerNext;try{next??=cliNext(cliArgs(process.argv.slice(2)),false)}catch{}
    console.error(JSON.stringify({outcome:'POWER_STOPPED',code:safeCode(error),receipt:error.powerReceipt,next,
    ...(error.providerCode && {providerCode:error.providerCode})},null,2));process.exitCode=2}
}
