import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { hash, readStack, tagMap } from './environment-cfn.mjs'
import { readPermanentTarget, targetOwnsStack, targetStackId } from '../platform-hosting-deploy-v1/permanent-target.mjs'
import { readPlatformJson, requireState } from '../platform-hosting-deploy-v1/permanent-cli.mjs'
import { initializationReadback } from '../platform-hosting-deploy-v1/platform-web-release.mjs'
import { readRdsEncryptionKey } from '../platform-hosting-deploy-v1/rds-encryption-key.mjs'
import { createHash } from 'node:crypto'
import { assertFargateService, assertServiceTags } from './environment-lifecycle.mjs'
import { isFirstOpenTenantHostname } from '../../ops/platform-hosting-v1/first-open-environment.ts'

export const edgeIds = { alb:'FirstOpenSharedAlb', listener:'FirstOpenSharedHttpsListener', rule:'FirstOpenSharedWebListenerRule',
  dns:'FirstOpenSharedWebDns', group:'FirstOpenSharedWebTargetGroup' }
export const arn = (scope, service, resource) => `arn:${scope.partition}:${service}:${scope.region}:${scope.account}:${resource}`
export const physical = (stack, id) => stack.bindings[id]?.physicalId
export const same = (a, b) => hash(a ?? null) === hash(b ?? null)
export const sorted = rows => [...rows].sort()
const digest = /^[a-f0-9]{64}$/
const shaImage = /@sha256:[a-f0-9]{64}$/
const stableStacks = ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE']
export const one = (rows, code) => { requireState(rows?.length === 1, code); return rows[0] }
export async function pages(request, service, action, params, field, token = 'NextToken') {
  const rows = [], seen = new Set()
  let next
  do {
    const result = await request(service, action, { ...params, ...(next && { [token==='NextMarker'?'Marker':token]:next }) })
    requireState(Array.isArray(result[field]), `POWER_INVENTORY_${field.toUpperCase()}`)
    rows.push(...result[field])
    next = result[token]
    requireState(!next || !seen.has(next) && seen.size < 100, 'POWER_INVENTORY_PAGINATION')
    if (next) seen.add(next)
  } while (next)
  return rows
}

export async function loadPowerMaterials(directory) {
  const load = name => readPlatformJson(join(directory, name))
  const [raw, deploy, web, preparation, control, release, readiness, foundationPlan, webPlan] = await Promise.all([
    'target.json','deploy.json','deploy-web.json','foundation-prepare.receipt.json','foundation-control.receipt.json',
    'foundation-web-release.receipt.json','control-readiness.json','foundation.plan.json','web.plan.json',
  ].map(load))
  const target = readPermanentTarget(raw), { scope } = target
  const scoped = value => ['account','region','environment','stackName'].every(key => value?.[key] === scope[key])
  const environment = value => {
    const other = readPermanentTarget(value.target)
    return same(other.scope,scope) && same(other.stackIds,target.stackIds) && same(other.network,target.network) &&
      same(other.rds,target.rds) && same(other.names,target.names) && same(other.edge,target.edge) &&
      value.coordinationTableId === target.coordinationTableId && same(value.scope,scope)
  }
  requireState(target.mode === 'update' && environment(deploy) && environment(web) &&
    [control.scope,release.scope,readiness.scope,foundationPlan.scope,webPlan.scope].every(scoped) &&
    preparation.account === scope.account && preparation.region === scope.region &&
    same(deploy.foundationPreparation,preparation) && same(web.foundationPreparation,preparation) &&
    preparation.resources?.vpc?.id === target.network.vpcId &&
    same(control.stackIds,target.stackIds) && readiness.stackId === target.stackIds.platform &&
    readiness.instance?.identifier === target.rds.identifier && readiness.instance.resourceId === control.rds?.resourceId &&
    readiness.instance.host === control.rds.host && readiness.instance.port === 5432 && readiness.database === control.rds.database &&
    readiness.initialization?.webDeploymentAllowed === true && release.readinessSha256 === hash(initializationReadback(readiness)) &&
    release.image === web.target.release?.image && release.sourceCommit === web.target.release?.sourceCommit && shaImage.test(release.image),
  'POWER_MATERIALS_SCOPE_OR_CONTROL_BINDING')
  const stage = webPlan.details?.web
  const cell = [...(webPlan.details?.foundation?.stacks ?? []), ...(foundationPlan.details?.foundation?.stacks ?? [])]
    .find(row => row.side === 'cell' && row.name === target.names.cell)
  requireState(foundationPlan.operation === 'deploy' && webPlan.operation === 'deploy' &&
    stage?.side === 'platform' && stage.name === target.names.platform && stage.image === release.image && cell &&
    [stage,cell].every(row => digest.test(row.targetSha256) && hash(row.target) === row.targetSha256), 'POWER_DEPLOYMENT_PLAN_BINDING')
  const approval = hash(webPlan)
  const paths = (await readdir(join(directory, 'evidence'), { withFileTypes:true })).filter(entry => entry.isFile() &&
    entry.name.startsWith(approval+'-') && /(?:-result-[a-f0-9-]+|web-acceptance-recovered)\.json$/.test(entry.name))
  let receipt
  for (const entry of paths) {
    const value = await load(join('evidence',entry.name))
    const proof = value.result ?? value
    if (value.approval === approval && proof.ok === true && ['DEPLOYED','ALREADY_READY','WEB_ACCEPTANCE_RECOVERED'].includes(proof.outcome) &&
      proof.runtime?.verified === true && proof.website?.verified === true && proof.runtime.stackId === target.stackIds.platform &&
      proof.runtime.domain === target.edge.domain && proof.runtime.imageDigest === release.image.split('@').at(-1) &&
      proof.runtime.rdsResourceId === readiness.instance.resourceId &&
      proof.runtime.serviceArn?.startsWith(arn(scope,'ecs',`service/${target.names.cluster}/`)) &&
      proof.runtime.taskDefinitionArn?.startsWith(arn(scope,'ecs','task-definition/'))) receipt = proof.runtime
  }
  requireState(receipt, 'POWER_VERIFIED_WEB_RECEIPT_REQUIRED')
  return { target, scope, readiness, image:release.image, receipt,
    templates:{ platform:stage.targetSha256, cell:cell.targetSha256 },
    materialSha256:hash([raw,deploy,web,preparation,control,release,readiness,foundationPlan,webPlan,receipt]) }
}

export async function readPowerStack(request, stackId, role, materials) {
  let described
  const stack = await readStack({ stacks:{ [role]:{stackId} } }, { async call(service, action, params) {
    const result = await request(service,action,params)
    if (action === 'describe-stacks') described = result.Stacks[0]
    return result
  } }, role,{allowCompleteRollback:true})
  if (role !== 'tenant') requireState(targetOwnsStack(materials.target,role,described,{requireTag:true}), 'POWER_STACK_OWNERSHIP')
  requireState(!stack.template.Transform && !Object.values(stack.template.Resources).some(row=>
    row.Type === 'AWS::CloudFormation::Stack' || row.Type.startsWith('Custom::') || row.Type === 'AWS::CloudFormation::CustomResource'),
  'POWER_STACK_NESTED_OR_CUSTOM_RESOURCES')
  return Object.defineProperty({ ...stack, name:described.StackName },'status',{value:described.StackStatus})
}

function tenantCandidate(tags, materials) {
  return Boolean(tags.CellId && [materials.target.names.cellCluster,materials.readiness.deploymentEnvironment?.cellKey].includes(tags.CellId)) ||
    Boolean(tags.AppInstanceId && [tags.Environment,tags.EnvironmentKey].includes(materials.scope.environment))
}

export async function readStacks(request, materials, base) {
  const { scope, target } = materials
  const stacks = await Promise.all(['platform','cell'].map(side=>readPowerStack(request,target.stackIds[side],side,materials)))
  const rows = await pages(request,'cloudformation','list-stacks',{ StackStatusFilter:stableStacks.concat([
    'REVIEW_IN_PROGRESS','CREATE_IN_PROGRESS','UPDATE_IN_PROGRESS','UPDATE_COMPLETE_CLEANUP_IN_PROGRESS','UPDATE_ROLLBACK_IN_PROGRESS','UPDATE_ROLLBACK_COMPLETE_CLEANUP_IN_PROGRESS',
    'ROLLBACK_IN_PROGRESS','ROLLBACK_COMPLETE','ROLLBACK_FAILED','UPDATE_ROLLBACK_FAILED','CREATE_FAILED','DELETE_IN_PROGRESS','DELETE_FAILED',
    'IMPORT_IN_PROGRESS','IMPORT_COMPLETE','IMPORT_ROLLBACK_IN_PROGRESS','IMPORT_ROLLBACK_FAILED','IMPORT_ROLLBACK_COMPLETE',
  ]) },'StackSummaries')
  const other = rows.filter(row=>!stacks.some(stack=>stack.stackId===row.StackId))
  for (const row of other) {
    const described = one((await request('cloudformation','describe-stacks',{StackName:row.StackId})).Stacks,'POWER_STACK_LIST_CHANGED')
    requireState(described.StackId===row.StackId,'POWER_STACK_LIST_CHANGED')
    const tags = tagMap(described.Tags)
    if (!tenantCandidate(tags,materials)) continue
    requireState(tags.ManagedBy==='techlong-provisioner' && tags.AppInstanceId && tags.WorkspaceId && tags.DeploymentId &&
      [tags.Environment,tags.EnvironmentKey].includes(scope.environment) &&
      [target.names.cellCluster,materials.readiness.deploymentEnvironment?.cellKey].includes(tags.CellId) &&
      targetStackId(scope,described.StackName,row.StackId), 'POWER_UNPROVEN_TENANT_ASSOCIATION')
    const stack = await readPowerStack(request,row.StackId,'tenant',materials)
    requireState(physical(stack,'TenantTaskDefinition') && physical(stack,'TenantTargetGroup') &&
      isFirstOpenTenantHostname(stack.parameters.TenantHostname ?? '',target.edge.tenantDomain) &&
      (stack.parameters.ClusterName === target.names.cellCluster || stack.parameters.ClusterName === arn(scope,'ecs','cluster/'+target.names.cellCluster)) &&
      stack.parameters.VpcId === target.network.vpcId &&
      stack.parameters.TaskSecurityGroupId === physical(stacks[0],'FirstOpenSharedTenantSecurityGroup'), 'POWER_TENANT_RUNTIME_BINDING')
    stacks.push(stack)
  }
  stacks.sort((a,b)=>a.role === b.role ? a.stackId.localeCompare(b.stackId) : ['platform','cell','tenant'].indexOf(a.role)-['platform','cell','tenant'].indexOf(b.role))
  if (base) {
    requireState(same(stacks.map(s=>s.stackId),base.stacks.map(s=>s.stackId)), 'POWER_STACK_ROSTER_CHANGED')
    requireState(stacks.every((stack,i)=>stack.tagHash===base.stacks[i].tagHash && stack.roleArn===base.stacks[i].roleArn &&
      same(Object.fromEntries(Object.entries(stack.parameterHashes).filter(([name])=>!['HttpsListenerArn','AlbDnsName','AlbCanonicalHostedZoneId'].includes(name))),
        Object.fromEntries(Object.entries(base.stacks[i].parameterHashes).filter(([name])=>!['HttpsListenerArn','AlbDnsName','AlbCanonicalHostedZoneId'].includes(name))))),
    'POWER_STACK_OWNER_OR_PARAMETER_DRIFT')
  }
  else requireState(stacks[0].templateSha256===materials.templates.platform && stacks[1].templateSha256===materials.templates.cell &&
    physical(stacks[0],'Service')===materials.receipt.serviceArn && physical(stacks[0],'TaskDefinition')===materials.receipt.taskDefinitionArn,
  'POWER_ORIGINAL_DEPLOYMENT_TEMPLATE_OR_SERVICE_CHANGED')
  return stacks
}

export async function readRds(request, materials, platform, expected) {
  const { scope,target,readiness } = materials, pin=readiness.instance
  const db = one((await request('rds','describe-db-instances',{ DBInstanceIdentifier:target.rds.identifier })).DBInstances,'POWER_RDS_REQUIRED')
  requireState(db.DBInstanceArn===arn(scope,'rds','db:'+target.rds.identifier) && db.DBInstanceIdentifier===pin.identifier &&
    db.DBInstanceIdentifier===physical(platform,'FirstOpenPostgresDatabase') && db.DbiResourceId===pin.resourceId &&
    db.Endpoint?.Address===pin.host && db.Endpoint.Port===pin.port && db.Engine==='postgres' && db.EngineVersion===pin.engineVersion &&
    !db.DBClusterIdentifier && db.DBSubnetGroup?.VpcId===target.network.vpcId && db.PubliclyAccessible===false && db.DeletionProtection===true &&
    db.StorageEncrypted===true && typeof db.KmsKeyId==='string' && (!target.rds.kmsKeyArn || target.rds.kmsKeyArn===db.KmsKeyId) &&
    same(db.VpcSecurityGroups?.map(row=>row.VpcSecurityGroupId).sort(),[physical(platform,'FirstOpenPostgresSecurityGroup')]),'POWER_RDS_PHYSICAL_BINDING')
  const binding = { id:db.DBInstanceIdentifier, arn:db.DBInstanceArn, resourceId:db.DbiResourceId, endpoint:db.Endpoint,
    vpcId:db.DBSubnetGroup.VpcId, kms:db.KmsKeyId, class:db.DBInstanceClass, storageType:db.StorageType, gib:db.AllocatedStorage,
    iops:db.Iops ?? null, multiAz:db.MultiAZ===true, deletionProtection:true }
  requireState(!expected || same(binding,expected.binding),'POWER_RDS_BINDING_CHANGED')
  return { binding, status:db.DBInstanceStatus, automaticRestartAt:db.AutomaticRestartTime ?? null }
}

export async function checkDatabaseNetworkConsumers(request, materials, platform, work) {
  const { scope,target }=materials
  const rdsGroup=physical(platform,'FirstOpenPostgresSecurityGroup')
  const appGroups=['FirstOpenPlatformWebSecurityGroup','FirstOpenSharedTenantSecurityGroup'].map(id=>physical(platform,id))
  const allowedTaskEnis=new Set(work.tasks.flatMap(row=>row.enis))
  requireState(rdsGroup && appGroups.every(Boolean),'POWER_DB_NETWORK_BINDINGS')
  const scoped={account:scope.account,region:scope.region,partition:scope.partition,environment:scope.environment,
    stackName:scope.stackName,vpc:target.network.vpcId}
  const adminOwner=createHash('sha256').update(JSON.stringify(scoped)).digest('hex')
  const rules=await pages(request,'ec2','describe-security-group-rules',{ Filters:[{Name:'group-id',Values:[rdsGroup]}] },'SecurityGroupRules')
  const adminGroups=[]
  for(const row of rules.filter(item=>item.IsEgress===false)) {
    const peer=row.ReferencedGroupInfo?.GroupId
    requireState(peer && row.GroupId===rdsGroup && row.IpProtocol==='tcp' && row.FromPort===5432 && row.ToPort===5432 &&
      !row.CidrIpv4 && !row.CidrIpv6 && !row.PrefixListId &&
      (!row.ReferencedGroupInfo.UserId || row.ReferencedGroupInfo.UserId===scope.account),'POWER_UNSCOPED_RDS_INGRESS')
    if(appGroups.includes(peer)) continue
    const group=one((await request('ec2','describe-security-groups',{GroupIds:[peer]})).SecurityGroups,'POWER_EXTERNAL_RDS_SECURITY_GROUP')
    const tags=tagMap(group.Tags)
    requireState(group.GroupName==='Techlong-RDS-Admin' && group.GroupId===peer && group.OwnerId===scope.account &&
      group.VpcId===target.network.vpcId && tags['techlong:rds-admin-tool']==='cloudshell-rds-access-v1' &&
      tags['techlong:rds-admin-owner']===adminOwner && digest.test(tags['techlong:rds-admin-approval']), 'POWER_EXTERNAL_RDS_SECURITY_GROUP_'+peer)
    adminGroups.push(peer)
  }
  const consumers=await pages(request,'ec2','describe-network-interfaces',{Filters:[{Name:'group-id',Values:[...appGroups,...adminGroups]}]},'NetworkInterfaces')
  requireState(consumers.every(row=>row.VpcId===target.network.vpcId && allowedTaskEnis.has(row.NetworkInterfaceId)),
    'POWER_EXTERNAL_RDS_NETWORK_CONSUMER_'+consumers.filter(row=>!allowedTaskEnis.has(row.NetworkInterfaceId)).map(row=>row.NetworkInterfaceId).join(','))
}

export const scalingParams = resourceId => ({ ServiceNamespace:'ecs', ScalableDimension:'ecs:service:DesiredCount', ResourceId:resourceId })
export async function readScaling(request, resourceId) {
  const rows=await pages(request,'application-autoscaling','describe-scalable-targets',{
    ServiceNamespace:'ecs', ScalableDimension:'ecs:service:DesiredCount', ResourceIds:[resourceId],
  },'ScalableTargets')
  requireState(rows.length<=1 && rows.every(row=>row.ResourceId===resourceId), 'POWER_SCALING_SCOPE')
  const row=rows[0]
  return row ? { ...scalingParams(resourceId), MinCapacity:row.MinCapacity, MaxCapacity:row.MaxCapacity,
    SuspendedState:row.SuspendedState ?? { DynamicScalingInSuspended:false,DynamicScalingOutSuspended:false,ScheduledScalingSuspended:false } } : null
}

export async function readServices(request, stacks, materials, base) {
  const { target,scope } = materials
  const serviceRows = []
  for (const stack of stacks) {
    const logical = stack.role==='tenant' ? 'TenantService' : 'Service'
    const id = physical(stack,logical)
    if (!id) continue
    const clusterName = stack.role==='tenant' ? target.names.cellCluster : target.names.cluster
    const cluster=arn(scope,'ecs','cluster/'+clusterName)
    const resource = stack.template.Resources[logical].Properties
    requireState(id.startsWith(arn(scope,'ecs',`service/${clusterName}/`)) && id.endsWith('/'+resource.ServiceName), 'POWER_ECS_SERVICE_SCOPE')
    const served=await request('ecs','describe-services',{cluster,services:[id],include:['TAGS']})
    const s=one(served.services,'POWER_ECS_SERVICE_MISSING')
    const taskDefinition=physical(stack,stack.role==='tenant' ? 'TenantTaskDefinition' : 'TaskDefinition')
    requireState(!served.failures?.length && s.serviceArn===id && s.clusterArn===cluster && s.taskDefinition===taskDefinition &&
      s.status==='ACTIVE' && s.schedulingStrategy==='REPLICA' && s.deploymentController?.type==='ECS', 'POWER_ECS_SERVICE_OWNERSHIP')
    assertServiceTags(s,stack,stack.role)
    assertFargateService(s,resource)
    const { taskDefinition:definition } = await request('ecs','describe-task-definition',{ taskDefinition })
    requireState(definition?.taskDefinitionArn===taskDefinition && definition.status==='ACTIVE' &&
      definition.containerDefinitions?.length && definition.containerDefinitions.every(row=>shaImage.test(row.image)), 'POWER_IMAGE_DIGEST_BINDING')
    if (stack.role==='platform') {
      const containers=definition.containerDefinitions
      requireState(containers.some(row=>row.image===materials.image), 'POWER_WEB_IMAGE_CHANGED')
      requireState(containers.some(row=>row.environment?.some(entry=>entry.name==='TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED' && entry.value==='false')),
        'POWER_FIRST_OPEN_ADMISSION_NOT_CLOSED')
      requireState(!containers.some(row=>(row.environment ?? []).some(entry=>
        (/FIRST_OPEN.*ENABLED|CONTROLLER_ENABLED/.test(entry.name)) && !['0','false'].includes(entry.value))),
      'POWER_FIRST_OPEN_ADMISSION_NOT_CLOSED')
    }
    const taskPins=definition.containerDefinitions.map(({name,image,secrets,environment,command})=>({name,image,
      secretRefs:(secrets ?? []).map(row=>({name:row.name,valueFrom:row.valueFrom})),
      settingsSha256:hash([environment ?? [],command ?? []])}))
    const binding={ stackId:stack.stackId, role:stack.role, domain:stack.role==='tenant' ? stack.parameters.TenantHostname : target.edge.domain,
      id, cluster, taskDefinition, taskPins, cpu:Number(definition.cpu), memory:Number(definition.memory),
      architecture:definition.runtimePlatform?.cpuArchitecture ?? 'X86_64', publicIp:s.networkConfiguration?.awsvpcConfiguration?.assignPublicIp==='ENABLED',
      serviceConfigurationSha256:hash([s.loadBalancers,s.networkConfiguration,s.deploymentConfiguration,s.capacityProviderStrategy,s.platformVersion,s.enableExecuteCommand]),
      group:physical(stack,stack.role==='tenant' ? 'TenantTargetGroup' : edgeIds.group), templateDesired:resource.DesiredCount }
    const network=s.networkConfiguration?.awsvpcConfiguration
    const appSubnets=['A','B'].map(suffix=>physical(stacks[0],'FirstOpenSharedApplicationSubnet'+suffix))
    const expectedGroup=physical(stacks[0],stack.role==='tenant'?'FirstOpenSharedTenantSecurityGroup':'FirstOpenPlatformWebSecurityGroup')
    requireState(Number.isFinite(binding.cpu) && Number.isFinite(binding.memory) && binding.cpu>0 && binding.memory>0 &&
      s.loadBalancers?.length===1 && s.loadBalancers[0].targetGroupArn===binding.group &&
      expectedGroup && same(network?.securityGroups,[expectedGroup]) && appSubnets.every(Boolean) &&
      same(sorted(network?.subnets ?? []),sorted(appSubnets)) &&
      taskPins.every(item=>item.secretRefs.every(secret=>{
        const prefix=arn(scope,'secretsmanager','secret:')
        return secret.valueFrom?.startsWith(prefix) && /^[^:]+:[^:]*::[a-zA-Z0-9-]{32,64}$/.test(secret.valueFrom.slice(prefix.length))
      })) &&
      [s.desiredCount,s.runningCount,s.pendingCount].every(value=>Number.isInteger(value)&&value>=0), 'POWER_SERVICE_CONFIGURATION')
    const previous=base?.services.find(row=>row.binding.stackId===stack.stackId)
    requireState(!base || previous && same(binding,previous.binding),'POWER_SERVICE_CONFIGURATION_CHANGED')
    const scale=await readScaling(request,`service/${clusterName}/${s.serviceName}`)
    serviceRows.push({ binding, desired:s.desiredCount, running:s.runningCount, pending:s.pendingCount,
      scale, stable:s.deployments?.length===1 && !s.deployments?.some(row=>row.rolloutState==='IN_PROGRESS') })
  }
  const observations=[]
  for (const key of ['cluster','cellCluster']) {
    const cluster=arn(scope,'ecs','cluster/'+target.names[key])
    const known=serviceRows.filter(row=>row.binding.cluster===cluster)
    const ids=await pages(request,'ecs','list-services',{cluster},'serviceArns','nextToken')
    requireState(same(sorted(ids),sorted(known.map(row=>row.binding.id))), 'POWER_UNKNOWN_ECS_SERVICE')
    const tasks=await pages(request,'ecs','list-tasks',{cluster,desiredStatus:'RUNNING'},'taskArns','nextToken')
    for (let i=0;i<tasks.length;i+=100) {
      const reply=await request('ecs','describe-tasks',{cluster,tasks:tasks.slice(i,i+100)})
      requireState(!reply.failures?.length && reply.tasks?.length===tasks.slice(i,i+100).length,'POWER_ECS_TASK_INVENTORY')
      for (const row of reply.tasks) {
        const service=known.find(item=>row.group==='service:'+item.binding.id.split('/').at(-1))
        requireState(service && row.taskDefinitionArn===service.binding.taskDefinition && row.clusterArn===cluster &&
          row.taskArn?.startsWith(arn(scope,'ecs','task/')), 'POWER_ACTIVE_STANDALONE_OR_UNSCOPED_TASK')
        observations.push({ arn:row.taskArn,status:row.lastStatus, service:service.binding.id,
          containerDigests:Object.fromEntries((row.containers ?? []).map(container=>[container.name,container.imageDigest])),
          privateIps:(row.attachments ?? []).flatMap(a=>(a.details ?? []).filter(d=>d.name==='privateIPv4Address').map(d=>d.value)).sort(),
          enis:(row.attachments ?? []).flatMap(a=>(a.details ?? []).filter(d=>d.name==='networkInterfaceId').map(d=>d.value)).sort() })
      }
    }
  }
  return { services:serviceRows, tasks:observations.sort((a,b)=>a.arn.localeCompare(b.arn)) }
}

export async function checkRecoveryMaterials(request, materials, base, now) {
  const {scope,target}=materials, platform=base.stacks[0]
  const images=new Set(), secrets=new Map(), roles=new Set()
  function secret(value) {
    const match=/^([^:]+):([^:]*):{2}([A-Za-z0-9-]{32,64})$/.exec(value?.slice(arn(scope,'secretsmanager','secret:').length))
    requireState(value?.startsWith(arn(scope,'secretsmanager','secret:')) && match,'POWER_RECOVERY_SECRET_REFERENCE')
    const id=arn(scope,'secretsmanager','secret:'+match[1])
    if(!secrets.has(id))secrets.set(id,new Set())
    secrets.get(id).add(match[3])
  }
  for(const row of base.services) {
    const {binding}=row, id=binding.taskDefinition
    const {taskDefinition:live}=await request('ecs','describe-task-definition',{taskDefinition:id})
    requireState(live?.taskDefinitionArn===id && live.status==='ACTIVE' && live.containerDefinitions?.length===binding.taskPins.length,
      'POWER_RECOVERY_TASK_DEFINITION_'+id)
    requireState(same(live.containerDefinitions.map(({name,image,secrets,environment,command})=>({name,image,
      secretRefs:(secrets ?? []).map(({name,valueFrom})=>({name,valueFrom})),settingsSha256:hash([environment ?? [],command ?? []])})),binding.taskPins),
    'POWER_RECOVERY_TASK_PINS_'+id)
    requireState(live.executionRoleArn && (binding.role!=='tenant' || live.taskRoleArn),'POWER_RECOVERY_TASK_ROLE_'+id)
    for(const role of [live.executionRoleArn,live.taskRoleArn].filter(Boolean))roles.add(role)
    for(const pin of binding.taskPins) {
      images.add(pin.image)
      for(const {valueFrom} of pin.secretRefs)secret(valueFrom)
    }
  }
  for(const image of images) {
    const match=/^(\d{12})\.dkr\.ecr\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?\/([a-z0-9._/-]+)@(sha256:[a-f0-9]{64})$/.exec(image)
    requireState(match && match[1]===scope.account && match[2]===scope.region,'POWER_RECOVERY_ECR_SCOPE_'+image)
    const [,registryId,,repositoryName,imageDigest]=match
    const observed=await request('ecr','describe-images',{registryId,repositoryName,imageIds:[{imageDigest}]}).catch(error=>{
      if(['ImageNotFoundException','RepositoryNotFoundException'].includes(error.providerCode))return {imageDetails:[]}
      throw error
    })
    requireState(observed.imageDetails?.length===1 && observed.imageDetails[0].imageDigest===imageDigest &&
      observed.imageDetails[0].registryId===registryId && observed.imageDetails[0].repositoryName===repositoryName &&
      ['ACTIVE',undefined].includes(observed.imageDetails[0].imageStatus),'POWER_RECOVERY_ECR_IMAGE_'+repositoryName)
  }
  for(const [id,versions] of secrets) {
    const value=await request('secretsmanager','describe-secret',{SecretId:id}).catch(error=>{
      if(error.providerCode==='ResourceNotFoundException')return {}
      throw error
    })
    requireState(value.ARN===id && !value.DeletedDate && !value.DeletionDate,'POWER_RECOVERY_SECRET_UNAVAILABLE_'+id)
    const missing=[...versions].filter(version=>!Array.isArray(value.VersionIdsToStages?.[version]))
    if(missing.length) {
      const all=await pages(request,'secretsmanager','list-secret-version-ids',{SecretId:id,IncludeDeprecated:true},'Versions')
      requireState(missing.every(version=>all.some(row=>row.VersionId===version)),'POWER_RECOVERY_SECRET_VERSION_'+id)
    }
  }
  for(const role of roles) {
    requireState(role.startsWith(`arn:${scope.partition}:iam::${scope.account}:role/`),'POWER_RECOVERY_ROLE_SCOPE')
    const value=await request('iam','get-role',{RoleName:role.split('/').at(-1)})
    requireState(value.Role?.Arn===role,'POWER_RECOVERY_ROLE_'+role)
  }
  const vpcId=target.network.vpcId
  const subnets=['A','B'].map(suffix=>physical(platform,'FirstOpenSharedApplicationSubnet'+suffix))
  const groups=['FirstOpenSharedAlbSecurityGroup','FirstOpenSharedTenantSecurityGroup','FirstOpenPlatformWebSecurityGroup','FirstOpenPostgresSecurityGroup']
    .map(id=>physical(platform,id))
  const [net,subs,sgs,cert]=await Promise.all([
    request('ec2','describe-vpcs',{VpcIds:[vpcId]}),request('ec2','describe-subnets',{SubnetIds:subnets}),
    request('ec2','describe-security-groups',{GroupIds:groups}),request('acm','describe-certificate',{CertificateArn:target.edge.certificateArn}),
    readRdsEncryptionKey(request,scope,target.rds,{actualArn:base.rds.binding.kms}),
  ])
  requireState(net.Vpcs?.length===1 && net.Vpcs[0].VpcId===vpcId && net.Vpcs[0].OwnerId===scope.account && net.Vpcs[0].State==='available' &&
    same(sorted(subs.Subnets?.map(row=>row.SubnetId) ?? []),sorted(subnets)) && subs.Subnets.every(row=>row.VpcId===vpcId && row.OwnerId===scope.account && row.State==='available') &&
    same(sorted(sgs.SecurityGroups?.map(row=>row.GroupId) ?? []),sorted(groups)) && sgs.SecurityGroups.every(row=>row.VpcId===vpcId && row.OwnerId===scope.account),
  'POWER_RECOVERY_NETWORK_BINDINGS')
  const certificate=cert.Certificate
  requireState(certificate?.CertificateArn===target.edge.certificateArn && certificate.Status==='ISSUED' &&
    Date.parse(certificate.NotAfter)>now && [target.edge.domain,'*.'+target.edge.tenantDomain].every(host=>
      certificate.SubjectAlternativeNames?.some(pattern=>pattern===host || !host.startsWith('*.') && pattern.startsWith('*.') &&
        pattern.slice(2)===host.split('.').slice(1).join('.'))),'POWER_RECOVERY_CERTIFICATE')
  return {images:images.size,secretVersions:[...secrets.values()].reduce((sum,versions)=>sum+versions.size,0),roles:roles.size,
    secretJsonKeys:'REFERENCE_ONLY_NO_SECRET_VALUE_READ'}
}
