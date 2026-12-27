import { hash } from './environment-cfn.mjs'
import { arn, checkDatabaseNetworkConsumers, one, pages, readRds, readScaling, readServices, readStacks, same } from './foundation-power-inventory.mjs'
import { readEdge } from './foundation-power-cfn.mjs'
import { requireState } from '../platform-hosting-deploy-v1/permanent-cli.mjs'
import prices from '../aws-sandbox/reviews/platform-hosting-w7b.prices.json' with {type:'json'}

const scheduleFields=['Name','GroupName','ScheduleExpression','ScheduleExpressionTimezone','StartDate','EndDate','FlexibleTimeWindow',
  'Target','KmsKeyArn','Description','ActionAfterCompletion'];
const select=(value,keys)=>Object.fromEntries(keys.filter(key=>value[key]!==undefined).map(key=>[key,value[key]]))
const scopedTarget=(target,clusters)=>clusters.includes(target?.Arn)
const disabled={DynamicScalingInSuspended:true,DynamicScalingOutSuspended:true,ScheduledScalingSuspended:true}
export const suspended = scaling => scaling && { ...scaling,MinCapacity:0,SuspendedState:disabled }

export async function readSource(request, item) {
  if (item.kind==='scheduler') {
    const row=await request('scheduler','get-schedule',item.params)
    requireState(row.Arn===item.id && row.Name===item.params.Name && row.GroupName===item.params.GroupName &&
      ['DISABLED','ENABLED'].includes(row.State),'POWER_SCHEDULER_IDENTITY')
    const input=select(row,scheduleFields)
    return {state:row.State, sha256:hash(input), input}
  }
  const row=await request('events','describe-rule',item.params)
  requireState(row.Arn===item.id && ['DISABLED','ENABLED'].includes(row.State),
    'POWER_EVENT_RULE_IDENTITY')
  const targets=await pages(request,'events','list-targets-by-rule',{Rule:item.params.Name,EventBusName:item.params.EventBusName},'Targets')
  return {state:row.State, sha256:hash([row.ScheduleExpression,row.EventPattern,targets.sort((a,b)=>a.Id.localeCompare(b.Id))]), targets}
}

async function sources(request, stacks, materials) {
  const {target,scope}=materials
  const clusters=['cluster','cellCluster'].map(key=>arn(scope,'ecs','cluster/'+target.names[key]))
  const plans=[]
  const ownsTarget=target=>scopedTarget(target,clusters) && stacks.some(stack=>{
    const cluster=clusters[stack.role==='tenant'?1:0]
    const definition=stack.bindings[stack.role==='tenant'?'TenantTaskDefinition':'TaskDefinition']?.physicalId
    return target.Arn===cluster && definition===target.EcsParameters?.TaskDefinitionArn
  })
  const ownsRule=async (item,target)=>{
    const {Tags}=await request('events','list-tags-for-resource',{ResourceARN:item.id})
    const tags=Object.fromEntries((Tags ?? []).map(({Key,Value})=>[Key,Value]))
    const stack=stacks.find(row=>row.stackId===tags['aws:cloudformation:stack-id'])
    const physical=stack && Object.entries(stack.bindings).some(([logical,binding])=>binding.physicalId===item.id &&
      tags['aws:cloudformation:logical-id']===logical && binding.type==='AWS::Events::Rule')
    // An environment tag alone is insufficient. The independent owner and
    // immutable deployment-stack association are both required for a standalone control.
    const managed=tags.TechlongPlatformOwner===materials.target.owner && tags.TechlongPowerStackId===materials.target.stackIds.platform &&
      tags.TechlongPowerControl==='ecs-compute'
    requireState((physical || managed) && target.every(ownsTarget),`POWER_UNOWNED_COMPUTE_SCHEDULE_${item.id}`)
  }
  const groups=new Map()
  const ownsSchedule=async (item,target)=>{
    const {Name,GroupName}=item.params
    const groupArn=arn(scope,'scheduler','schedule-group/'+GroupName)
    requireState(GroupName!=='default' && item.id===arn(scope,'scheduler',`schedule/${GroupName}/${Name}`) && ownsTarget(target),
      `POWER_UNOWNED_COMPUTE_SCHEDULE_${item.id}`)
    const physical=stacks.flatMap(stack=>Object.entries(stack.bindings).filter(([logical,binding])=>{
      if(binding.type!=='AWS::Scheduler::Schedule')return false
      const props=stack.template.Resources[logical]?.Properties
      const resolve=value=>typeof value==='string'?value:stack.parameters[value?.Ref] ?? stack.bindings[value?.Ref]?.physicalId
      return resolve(props?.Name)===Name && resolve(props?.GroupName)===GroupName &&
        [item.id,Name,`${GroupName}/${Name}`].includes(binding.physicalId)
    }).map(([logical])=>({stackId:stack.stackId,logical,groupArn})))
    requireState(physical.length===1,`POWER_UNOWNED_COMPUTE_SCHEDULE_${item.id}`)
    if(!groups.has(groupArn)) {
      const group=await request('scheduler','get-schedule-group',{Name:GroupName})
      requireState(group.Arn===groupArn && group.Name===GroupName && group.State==='ACTIVE',`POWER_SCHEDULE_GROUP_IDENTITY_${groupArn}`)
      const {Tags}=await request('scheduler','list-tags-for-resource',{ResourceArn:groupArn})
      requireState(Array.isArray(Tags) && Tags.every(tag=>tag.Key!=='TechlongPlatformOwner' || tag.Value===materials.target.owner),
        `POWER_SCHEDULE_GROUP_OWNER_${groupArn}`)
      groups.set(groupArn,true)
    }
    return physical[0]
  }
  const schedules=await pages(request,'scheduler','list-schedules',{},'Schedules')
  for (const stack of stacks.filter(row=>row.role==='tenant')) {
    const cleanup=stack.bindings.TenantCleanupSchedule
    if(!cleanup)continue
    const exact=schedules.filter(schedule=>schedule.Arn===cleanup.physicalId || schedule.Arn?.endsWith('/'+cleanup.physicalId))
    requireState(exact.length===1 && exact[0].State==='DISABLED','POWER_ACTIVE_OR_UNCONFIRMED_TENANT_LIFECYCLE_SCHEDULE_'+cleanup.physicalId)
  }
  for (const row of schedules.filter(schedule=>scopedTarget(schedule.Target,clusters))) {
    requireState(row.Arn?.startsWith(arn(scope,'scheduler','schedule/')) && /^[\w.-]{1,64}$/.test(row.Name) &&
      /^[\w.-]{1,64}$/.test(row.GroupName), 'POWER_SCHEDULER_SCOPE')
    const item={kind:'scheduler',id:row.Arn,params:{Name:row.Name,GroupName:row.GroupName}}
    const current=await readSource(request,item)
    const ownership=await ownsSchedule(item,current.input.Target)
    requireState(scopedTarget(current.input.Target,clusters) && current.input.Target.EcsParameters &&
      (!current.input.ScheduleExpression?.startsWith('at(') || current.state==='DISABLED'), 'POWER_UNSAFE_ECS_SCHEDULE_'+row.Arn)
    plans.push({...item,ownership,state:current.state,sha256:current.sha256})
  }
  for (const bus of await pages(request,'events','list-event-buses',{},'EventBuses')) {
    for (const rule of await pages(request,'events','list-rules',{EventBusName:bus.Name},'Rules')) {
      const targets=await pages(request,'events','list-targets-by-rule',{Rule:rule.Name,EventBusName:bus.Name},'Targets')
      if (!targets.some(row=>scopedTarget(row,clusters))) continue
      requireState(rule.Arn?.startsWith(arn(scope,'events','rule/')) && targets.every(row=>scopedTarget(row,clusters) && row.EcsParameters) &&
        !rule.ManagedBy, 'POWER_SHARED_OR_MANAGED_EVENT_RULE_'+rule.Arn)
      const item={kind:'event',id:rule.Arn,params:{Name:rule.Name,EventBusName:bus.Name}}
      const live=await readSource(request,item)
      requireState(live.targets.length && live.targets.every(row=>scopedTarget(row,clusters) && row.EcsParameters),'POWER_EVENT_TARGETS_CHANGED')
      await ownsRule(item,live.targets)
      plans.push({...item,state:live.state,sha256:live.sha256})
    }
  }
  return plans.sort((a,b)=>a.id.localeCompare(b.id))
}

export async function inventory(request, materials, base, deep, {status=false,partial=false,priorAliases,dnsActions}={}) {
  const stacks=await readStacks(request,materials,base)
  let edgeError
  const [rds,work,edge,scheduled]=await Promise.all([
    readRds(request,materials,stacks[0],base?.rds),readServices(request,stacks,materials,base),
    readEdge(request,stacks,materials,{allZones:deep,partial,priorAliases,dnsActions}).catch(error=>{
      if(!status)throw error
      edgeError=error.providerCode ?? error.message;return null
    }),sources(request,stacks,materials),
  ])
  await checkDatabaseNetworkConsumers(request,materials,stacks[0],work)
  return { stacks,rds,edge,sources:scheduled,...work,...(edgeError&&{edgeError}) }
}

export async function liveService(request, binding) {
  const result=await request('ecs','describe-services',{cluster:binding.cluster,services:[binding.id]})
  const row=one(result.services,'POWER_SERVICE_RUNTIME_MISSING')
  requireState(!result.failures?.length && row.status==='ACTIVE' && row.serviceArn===binding.id && row.clusterArn===binding.cluster &&
    row.taskDefinition===binding.taskDefinition && hash([row.loadBalancers,row.networkConfiguration,row.deploymentConfiguration,
      row.capacityProviderStrategy,row.platformVersion,row.enableExecuteCommand])===binding.serviceConfigurationSha256,
  'POWER_SERVICE_RUNTIME_DRIFT')
  return {desired:row.desiredCount,running:row.runningCount,pending:row.pendingCount,
    stable:row.deployments?.length===1 && !row.deployments.some(item=>item.rolloutState==='IN_PROGRESS')}
}

export async function waitEnis(request, ids, wait) {
  for(let i=0;i<ids.length;i+=100) await wait(async()=> (await pages(request,'ec2','describe-network-interfaces',{
    Filters:[{Name:'network-interface-id',Values:ids.slice(i,i+100)}],
  },'NetworkInterfaces')).length===0,'POWER_TASK_ENI_OR_IPV4_STILL_PRESENT')
}

export async function setSources(request, originals, stop, step) {
  for (const row of originals) {
    const desired=stop?'DISABLED':row.state
    const read=async()=>{
      const now=await readSource(request,row)
      requireState(now.sha256===row.sha256,'POWER_RESTART_SOURCE_DRIFT')
      return now
    }
    const current=await read()
    const input=row.kind==='scheduler'?{...current.input,State:desired}:row.params
    const action=row.kind==='scheduler'?'update-schedule':desired==='DISABLED'?'disable-rule':'enable-rule'
    await step('source-'+row.id, row.kind==='scheduler'?'scheduler':'events',action,input,async()=>{
      const result=await read()
      return result.state===desired
    })
  }
}

export async function setScaling(request, originals, stop, step) {
  for (const {scale} of originals) {
    if (!scale) continue
    const desired=stop?suspended(scale):scale
    await step('scaling-'+scale.ResourceId,'application-autoscaling','register-scalable-target',desired,async()=>{
      const live=await readScaling(request,scale.ResourceId)
      requireState(same(live,scale)||same(live,suspended(scale)),'POWER_SCALING_SETTING_DRIFT')
      return same(live,desired)
    })
  }
}

export async function verifyHealth(request, health, observed, base, wait) {
  for(const before of base.services.filter(row=>row.desired>0)) {
    const row=observed.services.find(item=>item.binding.stackId===before.binding.stackId)
    requireState(row && row.desired===before.desired && row.running===before.desired && row.pending===0,'POWER_RUNTIME_COUNT_MISMATCH')
    const tasks=observed.tasks.filter(task=>task.service===row.binding.id)
    const addresses=tasks.flatMap(task=>task.privateIps).sort()
    requireState(tasks.length===row.desired && addresses.length===row.desired && new Set(addresses).size===addresses.length &&
      tasks.every(task=>task.status==='RUNNING' && row.binding.taskPins.every(pin=>
        task.containerDigests[pin.name]===pin.image.split('@')[1])),'POWER_RESTORED_RUNNING_IMAGE_OR_IP')
    await wait(async()=>{
      const {TargetHealthDescriptions:targets}=await request('elbv2','describe-target-health',{TargetGroupArn:row.binding.group})
      return targets?.length===row.desired && targets.every(target=>target.TargetHealth?.State==='healthy') &&
        same(targets.map(target=>target.Target?.Id).sort(),addresses)
    },'POWER_TARGET_GROUP_NOT_HEALTHY')
    const paths=row.binding.role==='platform'?['/api/health']:['/health','/ready']
    for (const path of paths) await wait(async()=>await health(`https://${row.binding.domain}${path}`)===200,'POWER_HTTPS_HEALTH_CHECK_FAILED')
  }
}

export function estimatePower(region, observed, base=observed, now=Date.now()) {
  const count=rows=>rows.reduce((sum,row)=>sum+row.running,0)
  const billable=base.services.map(row=>({domain:row.binding.domain,replicas:row.desired,cpu:row.binding.cpu,memoryMiB:row.binding.memory,publicIpv4:row.binding.publicIp}))
  const current={ecsTasks:count(observed.services),rdsCompute:observed.rds.status==='available',rdsStorageGiB:observed.rds.binding.gib,
    alb:!!observed.edge,estimatedAlbIpv4:observed.edge?.zones ?? 0}
  const exclusions=['ALB LCU','额外或滚动任务与 IPv4','RDS IOPS、快照和备份超额','S3、ECR、CloudFront、Route 53、Secret、KMS 和 DynamoDB',
    '网络流量、请求、税费与折扣']
  const auto=Date.parse(observed.rds.automaticRestartAt)
  const timing={automaticRestartAt:observed.rds.automaticRestartAt,remainingStoppedHours:Number.isFinite(auto)?Math.max(0,(auto-now)/3600000):null}
  if (prices.region!==region || base.services.some(row=>row.binding.architecture!=='X86_64') || base.rds.binding.class!=='db.t4g.micro' ||
    base.rds.binding.storageType!=='gp3' || base.rds.binding.multiAz) return { region,current,billable,...timing,pricing:'区域或规格缺少仓库已核验单价',exclusions }
  const rate=key=>Number(prices.rates[key].usd)
  const taskHour=(rows,key)=>rows.reduce((sum,row)=>sum+row[key]*(row.binding.cpu/1024*rate('x86LinuxVcpuHour')+
    row.binding.memory/1024*rate('x86LinuxMemoryGbHour')+(row.binding.publicIp?rate('inUsePublicIpv4Hour'):0)),0)
  const storage=base.rds.binding.gib*0.127, units=(base.edge ?? observed.edge)?.zones ?? 0
  const edge=rate('albHour')+units*rate('inUsePublicIpv4Hour'), database=0.018
  const round=value=>Math.round(value*100)/100
  const cost=hour=>({ daily:round(24*(hour+storage/730)),monthly:round(730*hour+storage) })
  const normal=taskHour(base.services,'desired')+edge+(base.rds.status==='available'?database:0)
  return {region,currency:'USD',monthlyHours:730,current,billable,...timing,
    estimated:{current:cost(taskHour(observed.services,'running')+(observed.edge?edge:0)+(current.rdsCompute?database:0)),
      normal:cost(normal),ordinaryPaused:cost(edge),deepPaused:cost(0),
      ordinaryMonthlySavings:round(730*(normal-edge)),deepMonthlySavings:round(730*normal),
      rdsAutoRestartHourly:database},exclusions}
}
