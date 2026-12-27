import { canonical, hash, references, tagMap } from './environment-cfn.mjs'
import { arn, edgeIds, one, pages, physical, readPowerStack, same, sorted } from './foundation-power-inventory.mjs'
import { requireState } from '../platform-hosting-deploy-v1/permanent-cli.mjs'

const own = (v,k)=>Object.hasOwn(v,k)
const absent = (error, code)=>error.providerCode===code || error.code===code
const complete=new Set(['CREATE_COMPLETE','UPDATE_COMPLETE','UPDATE_ROLLBACK_COMPLETE'])

export function imports(value) {
  if (!value || typeof value!=='object') return []
  if (Array.isArray(value)) return value.flatMap(imports)
  if (own(value,'Fn::ImportValue')) {
    requireState(typeof value['Fn::ImportValue']==='string','POWER_DYNAMIC_EXPORT_REFERENCE_UNSUPPORTED')
    return [value['Fn::ImportValue']]
  }
  return Object.values(value).flatMap(imports)
}

function discard(template, ids, exports) {
  const next=structuredClone(template)
  const drops = value=>references(value).some(id=>ids.includes(id)) || imports(value).some(name=>exports.includes(name))
  for (const id of ids) {
    const row=next.Resources[id]
    requireState(row && !row.DeletionPolicy && !row.UpdateReplacePolicy,'POWER_EDGE_RESOURCE_HAS_RETENTION_POLICY')
    delete next.Resources[id]
  }
  for (const [key,output] of Object.entries(next.Outputs ?? {})) if (drops(output)) delete next.Outputs[key]
  requireState(!drops(next.Resources),'POWER_EDGE_REFERENCE_OUTSIDE_REMOVAL_SCOPE')
  return next
}

const allowedEdgeTypes = new Set(['AWS::ECS::Service','AWS::ElasticLoadBalancingV2::LoadBalancer','AWS::ElasticLoadBalancingV2::Listener',
  'AWS::ElasticLoadBalancingV2::ListenerRule','AWS::Route53::RecordSet'])
const cfDns=(stack, host)=>Object.entries(stack.template.Resources).filter(([,row])=>row.Type==='AWS::Route53::RecordSet' &&
  normalizeDns(row.Properties?.Name?.Ref==='TenantHostname' ? stack.parameters.TenantHostname : row.Properties?.Name)===normalizeDns(host))
const normalizeDns=value=>typeof value==='string' ? value.toLowerCase().replace(/\.$/,'').replace(/^dualstack\./,'') : null

export function parkingTemplates(base) {
  const [platform]=base.stacks
  const remove=['Service',edgeIds.alb,edgeIds.listener,edgeIds.rule,edgeIds.dns]
  const parked=discard(platform.template,remove,[])
  const exports=Object.entries(platform.template.Outputs ?? {}).filter(([key,output])=>!own(parked.Outputs,key) && output.Export)
    .map(([,output])=>output.Export.Name)
  requireState(exports.length && exports.every(name=>typeof name==='string') && new Set(exports).size===exports.length, 'POWER_EXPORT_NAME_UNCONFIRMED')
  const rows=base.stacks.map(stack=>{
    if (stack.role==='platform') return { stackId:stack.stackId, template:parked }
    const ids=stack.role==='tenant' ? ['TenantService','TenantListenerRule',
      ...['TenantBusinessControlDenyRule'].filter(id=>stack.template.Resources[id]),
      ...cfDns(stack,stack.parameters.TenantHostname).map(([id])=>id)] : []
    requireState(ids.every(id=>allowedEdgeTypes.has(stack.template.Resources[id]?.Type)),'POWER_EDGE_RESOURCE_TYPE')
    return { stackId:stack.stackId, template:discard(stack.template,ids,exports) }
  })
  for (const {binding,desired} of base.services) requireState(binding.templateDesired===desired,'POWER_DEEP_REPLICA_DRIFT_REVIEW_REQUIRED')
  return { rows, exports }
}

export const aliasTargetMatches = (record,alb) => normalizeDns(record?.AliasTarget?.DNSName)===normalizeDns(alb.dns) &&
  record?.AliasTarget?.HostedZoneId===alb.zone

const sameAlias=(left,right)=>normalizeDns(left?.Name)===normalizeDns(right?.Name) && left?.Type===right?.Type &&
  normalizeDns(left?.AliasTarget?.DNSName)===normalizeDns(right?.AliasTarget?.DNSName) &&
  left?.AliasTarget?.HostedZoneId===right?.AliasTarget?.HostedZoneId && left?.AliasTarget?.EvaluateTargetHealth===right?.AliasTarget?.EvaluateTargetHealth

async function proveTenantAlias(request, materials, parent, zoneId, record, events) {
  const matches=[]
  for(const row of await events()) {
    const event=JSON.parse(row.CloudTrailEvent), p=event.requestParameters, batch=p?.changeBatch
    if(event.eventSource!=='route53.amazonaws.com' || event.eventName!=='ChangeResourceRecordSets' || event.errorCode ||
      p?.hostedZoneId?.replace(/^\/hostedzone\//,'')!==zoneId) continue
    for(const change of batch?.changes ?? []) {
      const value=change.resourceRecordSet
      if(normalizeDns(value?.name)!==normalizeDns(record.Name) || value.type!==record.Type) continue
      const target=value.aliasTarget
      matches.push({ event,change,batch,record:{Name:value.name,Type:value.type,AliasTarget:{DNSName:target?.dNSName??target?.dnsName,
        HostedZoneId:target?.hostedZoneId,EvaluateTargetHealth:target?.evaluateTargetHealth}} })
    }
  }
  matches.sort((a,b)=>Date.parse(b.event.eventTime)-Date.parse(a.event.eventTime))
  const last=matches[0], actor=last?.event.userIdentity
  let issuedFor=last?.batch.comment===`Techlong tenant DNS ${parent.stackId}` ||
    last?.batch.comment===`Techlong power restore ${parent.stackId}`
  if(last?.batch.comment==='Reviewed first Express acceptance; create exact absent name only') {
    const created=await pages(request,'cloudformation','describe-stack-events',{StackName:parent.stackId},'StackEvents')
    issuedFor=created.some(event=>{
      const delay=Date.parse(last.event.eventTime)-Date.parse(event.Timestamp)
      return event.StackId===parent.stackId && event.PhysicalResourceId===parent.stackId && event.ResourceType==='AWS::CloudFormation::Stack' &&
        event.ResourceStatus==='CREATE_COMPLETE' && /^express-workload-[a-f0-9]{64}$/.test(event.ClientRequestToken) && delay>=0 && delay<=45*60_000
    })
  }
  // Route 53 has no record tags. Require the exact last successful write
  // and a binding to the tenant stack's approved creation or restore.
  requireState(issuedFor && last.event.recipientAccountId===materials.scope.account &&
    (actor?.arn===materials.scope.principalArn || actor?.sessionContext?.sessionIssuer?.arn===materials.scope.principalArn) &&
    ['CREATE','UPSERT'].includes(last.change.action) && last.batch.changes.length===1 &&
    last.event.eventID && sameAlias(record,last.record) && (!matches[1] || matches[1].event.eventTime!==last.event.eventTime),
  'POWER_EXTERNAL_DNS_DEPENDENCY_'+normalizeDns(record.Name))
  return last.event.eventID
}

export async function readEdge(request, stacks, materials, { allZones=false,partial=false,priorAliases=[],dnsActions={} } = {}) {
  const { target,scope }=materials
  const platform=stacks[0], id=physical(platform,edgeIds.alb), listener=physical(platform,edgeIds.listener)
  if (!id) {
    const named=await request('elbv2','describe-load-balancers',{Names:[target.names.alb]})
      .catch(error=>{if(absent(error,'LoadBalancerNotFound'))return {LoadBalancers:[]};throw error})
    requireState(named.LoadBalancers?.length===0,'POWER_UNMANAGED_ALB_PRESENT')
    return null
  }
  const lb=one((await request('elbv2','describe-load-balancers',{LoadBalancerArns:[id]})).LoadBalancers,'POWER_ALB_READBACK')
  const arnPrefix=arn(scope,'elasticloadbalancing','loadbalancer/app/'+target.names.alb+'/')
  requireState(id.startsWith(arnPrefix) && lb.LoadBalancerArn===id && lb.VpcId===target.network.vpcId && lb.Type==='application' &&
    lb.Scheme==='internet-facing' && lb.IpAddressType==='ipv4' && lb.State?.Code==='active' &&
    Array.isArray(lb.AvailabilityZones) && lb.AvailabilityZones.length>=2 &&
    lb.SecurityGroups?.length===1 && lb.SecurityGroups[0]===physical(platform,'FirstOpenSharedAlbSecurityGroup') &&
    platform.outputs.FirstOpenSharedAlbArn===id && platform.outputs.FirstOpenSharedAlbDnsName===lb.DNSName &&
    platform.outputs.FirstOpenSharedAlbCanonicalHostedZoneId===lb.CanonicalHostedZoneId && platform.outputs.FirstOpenSharedHttpsListenerArn===listener,
  'POWER_ALB_PHYSICAL_BINDING')
  const alb={ id, dns:lb.DNSName, zone:lb.CanonicalHostedZoneId, listener, zones:lb.AvailabilityZones.length }
  const listeners=await pages(request,'elbv2','describe-listeners',{LoadBalancerArn:id},'Listeners','NextMarker')
  requireState(listeners.length===1 && listeners[0].ListenerArn===listener && listeners[0].LoadBalancerArn===id &&
    listeners[0].Port===443 && listeners[0].Protocol==='HTTPS','POWER_UNREVIEWED_ALB_LISTENER')
  const rules=await pages(request,'elbv2','describe-rules',{ListenerArn:listener},'Rules','NextMarker')
  const expectedRules=stacks.flatMap(stack=>Object.entries(stack.bindings).filter(([,binding])=>
    binding.type==='AWS::ElasticLoadBalancingV2::ListenerRule').map(([logical,{physicalId}])=>({ logical, physicalId, stack })))
  requireState(rules.filter(row=>row.IsDefault).length===1 && same(sorted(rules.filter(row=>!row.IsDefault).map(row=>row.RuleArn)),
    sorted(expectedRules.map(row=>row.physicalId))), 'POWER_EXTERNAL_LISTENER_RULE')
  for (const {logical,physicalId,stack} of expectedRules) {
    const live=rules.find(row=>row.RuleArn===physicalId)
    const declared=stack.template.Resources[logical].Properties
    const host=stack.role==='platform' ? target.edge.domain : stack.parameters.TenantHostname
    const values=live.Conditions?.filter(row=>row.Field==='host-header').flatMap(row=>row.HostHeaderConfig?.Values ?? row.Values ?? [])
    requireState(same(values,[host]) && Number(live.Priority)===declared.Priority, 'POWER_LISTENER_ROUTE_DRIFT')
    const forwards=(live.Actions ?? []).flatMap(row=>row.TargetGroupArn?[row.TargetGroupArn]:
      (row.ForwardConfig?.TargetGroups ?? []).map(group=>group.TargetGroupArn))
    const groupId=physical(stack,stack.role==='platform'?edgeIds.group:'TenantTargetGroup')
    const fixed=declared.Actions?.every(action=>action.Type==='fixed-response')
    requireState(fixed ? forwards.length===0 && live.Actions?.every(action=>action.Type==='fixed-response') : same(forwards,[groupId]),
      'POWER_LISTENER_TARGET_DRIFT')
  }
  const groups=await pages(request,'elbv2','describe-target-groups',{LoadBalancerArn:id},'TargetGroups','NextMarker')
  const desired=expectedRules.filter(({stack,logical})=>stack.template.Resources[logical].Properties.Actions?.some(action=>action.Type==='forward'))
    .map(({stack})=>physical(stack,stack.role==='tenant'?'TenantTargetGroup':edgeIds.group))
  requireState(same(sorted(groups.map(row=>row.TargetGroupArn)),sorted(desired)) && groups.every(row=>
    row.VpcId===target.network.vpcId && row.TargetType==='ip'), 'POWER_EXTERNAL_TARGET_GROUP')
  const zoneIds=allZones ? (await hostedZones(request)) : [target.edge.hostedZoneId]
  let trail
  const dnsEvents=()=>trail??=pages(request,'cloudtrail','lookup-events',{
    LookupAttributes:[{AttributeKey:'EventName',AttributeValue:'ChangeResourceRecordSets'}],MaxResults:50,
  },'Events')
  const aliases=[]
  for (const zoneId of zoneIds) for (const record of await zoneRecords(request,zoneId)) {
    const host=normalizeDns(record.Name)
    const pointsAtAlb=normalizeDns(record.AliasTarget?.DNSName)===normalizeDns(alb.dns) ||
      record.Type==='CNAME' && record.ResourceRecords?.some(row=>normalizeDns(row.Value)===normalizeDns(alb.dns))
    if (!pointsAtAlb) continue
    const parent=stacks.find(stack=>stack.role==='platform' && target.edge.domain===host || stack.role==='tenant' && stack.parameters.TenantHostname===host)
    const cf=parent && cfDns(parent,host).find(([,value])=>
      (value.Properties.HostedZoneId===zoneId || value.Properties.HostedZoneId?.Ref==='HostedZoneId' && zoneId===target.edge.hostedZoneId) &&
      value.Properties.Type===record.Type)
    let externalOwner=null
    if(allZones && !cf) {
      requireState(parent?.role==='tenant' && zoneId===target.edge.hostedZoneId && record.Type==='A' &&
        Object.keys(record).every(k=>['Name','Type','AliasTarget'].includes(k)) && aliasTargetMatches(record,alb), 'POWER_EXTERNAL_DNS_DEPENDENCY_'+host)
      const approved=priorAliases.find(row=>row.zoneId===zoneId && row.host===host && row.externalOwner?.stackId===parent.stackId)
      const rebound=approved && dnsActions['dns-'+zoneId+'-'+host] && dnsActions['dns-'+zoneId+'-'+host].status!=='REJECTED' &&
        record.AliasTarget.EvaluateTargetHealth===approved.record.AliasTarget.EvaluateTargetHealth
      externalOwner={stackId:parent.stackId,eventId:approved && (sameAlias(record,approved.record)||rebound)?approved.externalOwner.eventId:
        await proveTenantAlias(request,materials,parent,zoneId,record,dnsEvents)}
    }
    requireState(!allZones || (cf || externalOwner) && aliasTargetMatches(record,alb) && !record.SetIdentifier, 'POWER_EXTERNAL_DNS_DEPENDENCY_'+host)
    aliases.push({ zoneId,host,logicalId:cf?.[0] ?? null,record,...(externalOwner&&{externalOwner}) })
  }
  const names=[target.edge.domain,...stacks.filter(stack=>stack.role==='tenant').map(stack=>stack.parameters.TenantHostname)]
  requireState((partial?[target.edge.domain]:names).every(host=>aliases.some(row=>row.host===host && row.record.Type==='A' && aliasTargetMatches(row.record,alb))),
    'POWER_DNS_ALIAS_MISSING_OR_CHANGED')
  return { ...alb, listeners, rules, groups, aliases:aliases.sort((a,b)=>(a.zoneId+a.host+a.record.Type).localeCompare(b.zoneId+b.host+b.record.Type)) }
}

export function rebindTenantListener(template, original, overrides) {
  const result=structuredClone(template)
  for(const [key,value] of Object.entries(overrides)) {
    const definition=result.Parameters[key]
    if(!definition?.AllowedValues) continue
    requireState(definition.AllowedValues.length===1 && definition.Default===definition.AllowedValues[0] &&
      definition.Default===original.parameters[key],'POWER_FROZEN_INGRESS_PARAMETER_DRIFT')
    definition.AllowedValues=[value];definition.Default=value
  }
  return result
}

export async function switchTenantAliases(request, original, edge, stop, step) {
  for(const row of original?.aliases.filter(alias=>alias.externalOwner) ?? []) {
    const {record,zoneId,host,externalOwner}=row
    const wanted=stop?record:reboundAlias(record,edge)
    await step('dns-'+zoneId+'-'+host,'route53','change-resource-record-sets',{HostedZoneId:zoneId,ChangeBatch:{
      Comment:`Techlong power ${stop?'pause':'restore'} ${externalOwner.stackId}`,
      Changes:[{Action:stop?'DELETE':'CREATE',ResourceRecordSet:wanted}],
    }},async()=>{
      const values=(await zoneRecords(request,zoneId)).filter(value=>normalizeDns(value.Name)===host && value.Type==='A')
      requireState(values.length<=1 && (!values.length || sameAlias(values[0],wanted)),'POWER_TENANT_DNS_CHANGED_'+host)
      return stop?values.length===0:values.length===1
    })
  }
}

function reboundAlias(record,edge) {
  return {...record,AliasTarget:{...record.AliasTarget,HostedZoneId:edge.zone,
    DNSName:(record.AliasTarget.DNSName.startsWith('dualstack.')?'dualstack.':'')+edge.dns+(record.AliasTarget.DNSName.endsWith('.')?'.':'')}}
}

export async function assertTenantAliasProgress(request, aliases, edge, stop, actions) {
  const zones=new Map()
  for(const {record,zoneId,host} of aliases) {
    if(!zones.has(zoneId))zones.set(zoneId,await zoneRecords(request,zoneId))
    const rows=zones.get(zoneId).filter(row=>normalizeDns(row.Name)===host && ['A','CNAME'].includes(row.Type))
    const action=actions['dns-'+zoneId+'-'+host]?.status
    const original=action!=='VERIFIED'
    const updated=action && action!=='REJECTED'
    const before=stop?rows.length===1 && same(rows[0],record):rows.length===0
    const after=stop?rows.length===0:edge && rows.length===1 && sameAlias(rows[0],reboundAlias(record,edge)) &&
      Object.keys(rows[0]).every(k=>['Name','Type','AliasTarget'].includes(k))
    requireState(original && before || updated && after,'POWER_TENANT_DNS_CHANGED_'+host)
  }
}

export async function settledPauseAliases(request, aliases, actions, initiallyAbsent) {
  const restore=[]
  for(const alias of aliases) {
    const {zoneId,host,record}=alias
    const rows=(await zoneRecords(request,zoneId)).filter(row=>normalizeDns(row.Name)===host && ['A','CNAME'].includes(row.Type))
    const action=actions[`dns-${zoneId}-${host}`]
    const removed=action && action.status!=='REJECTED'
    requireState(removed || initiallyAbsent ? rows.length===0 : rows.length===1 && same(rows[0],record),
      `POWER_PAUSE_DNS_OUTCOME_UNCONFIRMED_${host}`)
    if(action?.changeId) {
      const {ChangeInfo}=await request('route53','get-change',{Id:action.changeId})
      requireState(ChangeInfo?.Id===action.changeId && ChangeInfo.Status==='INSYNC',`POWER_PAUSE_DNS_OUTCOME_UNCONFIRMED_${host}`)
    }
    if(removed || initiallyAbsent)restore.push(alias)
  }
  return restore
}

async function hostedZones(request) {
  const ids=[],seen=new Set()
  let marker
  do {
    const result=await request('route53','list-hosted-zones',marker?{Marker:marker}:{})
    requireState(Array.isArray(result.HostedZones) && typeof result.IsTruncated==='boolean','POWER_HOSTED_ZONES_UNCONFIRMED')
    ids.push(...result.HostedZones.map(row=>row.Id.replace(/^\/hostedzone\//,'')))
    marker=result.IsTruncated ? result.NextMarker : null
    requireState(!result.IsTruncated || marker && !seen.has(marker) && seen.size<100,'POWER_HOSTED_ZONES_PAGINATION')
    seen.add(marker)
  } while(marker)
  return ids
}

export async function zoneRecords(request, zoneId) {
  let cursor={}
  const rows=[],seen=new Set()
  do {
    const r=await request('route53','list-resource-record-sets',{HostedZoneId:zoneId,...cursor})
    requireState(Array.isArray(r.ResourceRecordSets) && typeof r.IsTruncated==='boolean','POWER_ZONE_RECORDS_UNCONFIRMED')
    rows.push(...r.ResourceRecordSets)
    cursor=r.IsTruncated ? {StartRecordName:r.NextRecordName,StartRecordType:r.NextRecordType,
      ...(r.NextRecordIdentifier && {StartRecordIdentifier:r.NextRecordIdentifier})} : null
    requireState(!r.IsTruncated || cursor.StartRecordName && cursor.StartRecordType && !seen.has(hash(cursor)) && seen.size<250,'POWER_ZONE_PAGINATION')
    seen.add(hash(cursor))
  } while(cursor)
  return rows
}

export async function checkImports(request, parking, stacks, empty=false) {
  for (const name of parking.exports) {
    const expected=empty?[]:stacks.filter(stack=>imports(stack.template).includes(name)).map(stack=>stack.name)
    const found=await pages(request,'cloudformation','list-imports',{ExportName:name},'Imports')
      .catch(error=>{
        // A Region with zero importers returns a service validation error.
        if (error.providerCode==='ValidationError' &&
          [name,`'${name}'`].some(candidate=>[`Export ${candidate} is not imported by any stack`,
            `Export ${candidate} is not imported by any stack.`].includes(error.providerDetail))) return []
        throw error
      })
    requireState(same(sorted(found),sorted(expected)),`POWER_EXTERNAL_EXPORT_IMPORTER_${name}_${found.join(',')}`)
  }
}

export async function verifyReleasedEdge(request, edge, vpc) {
  const load=await request('elbv2','describe-load-balancers',{LoadBalancerArns:[edge.id]})
    .catch(error=>{ if(absent(error,'LoadBalancerNotFound')) return {LoadBalancers:[]}; throw error })
  const enis=await pages(request,'ec2','describe-network-interfaces',{ Filters:[{Name:'vpc-id',Values:[vpc]},
    {Name:'description',Values:['ELB '+edge.id.split('loadbalancer/').at(-1)]}] },'NetworkInterfaces')
  if (load.LoadBalancers?.length!==0 || enis.length) return false
  for(const {zoneId,host,record} of edge.aliases) requireState(!(await zoneRecords(request,zoneId)).some(row=>
    normalizeDns(row.Name)===host && row.Type===record.Type),'POWER_DNS_ALIAS_STILL_PRESENT')
  return true
}

function deltas(before, after) {
  const ids=new Set([...Object.keys(before.Resources),...Object.keys(after.Resources)])
  const changes={}
  for (const id of ids) {
    const from=before.Resources[id], to=after.Resources[id]
    if (from && to) requireState(same(from,to),'POWER_PROTECTED_TEMPLATE_RESOURCE_CHANGED')
    else {
      const type=(from ?? to).Type
      requireState(allowedEdgeTypes.has(type),'POWER_CFN_RESOURCE_TYPE_NOT_ALLOWED')
      changes[id]={ action:from?'Remove':'Add',type }
    }
  }
  return changes
}

export const powerChangeToken=(approval,key,stackId)=>'techlong-power-'+hash([approval,key,stackId]).slice(0,36)

export async function transitionStack({ request,io,record, key, materials, original, from, to, overrides={} }) {
  if (same(from,to) && !Object.keys(overrides).length) return
  const stackId=original.stackId
  const token=powerChangeToken(io.approval,key,stackId)
  const read=async()=>{
    const live=one((await request('cloudformation','describe-stacks',{StackName:stackId})).Stacks,'POWER_STACK_STATE_UNCONFIRMED')
    requireState(live.StackId===stackId && (live.RoleARN ?? null)===original.roleArn && hash(tagMap(live.Tags))===original.tagHash,'POWER_STACK_OWNER_CHANGED')
    if (live.StackStatus.endsWith('_IN_PROGRESS')) return null
    requireState(complete.has(live.StackStatus),'POWER_STACK_CHANGE_FAILED')
    return readPowerStack(request,stackId,original.role,materials)
  }
  const desired=async observed=>{
    if (!observed || observed.templateSha256!==hash(to)) return false
    const events=await pages(request,'cloudformation','describe-stack-events',{StackName:stackId},'StackEvents')
    requireState(events.some(row=>row.PhysicalResourceId===stackId && row.StackId===stackId && row.ResourceStatus==='UPDATE_COMPLETE' &&
      row.ClientRequestToken===token+'-execute'),'POWER_CFN_APPLIED_EVENT_UNCONFIRMED')
    for (const [id,binding] of Object.entries(original.bindings)) if (to.Resources[id] &&
      !allowedEdgeTypes.has(binding.type)) requireState(observed.bindings[id]?.physicalId===binding.physicalId,'POWER_PROTECTED_RESOURCE_REPLACED')
    for (const name of original.parameterKeys) requireState(observed.parameterHashes[name]===
      (own(overrides,name)?hash(overrides[name]):original.parameterHashes[name]),'POWER_STACK_PARAMETER_CHANGED')
    return observed
  }
  const before=await io.wait(read,'POWER_STACK_WAIT')
  if (await desired(before)) return
  requireState(before.templateSha256===hash(from),'POWER_STACK_TEMPLATE_CHANGED')
  const shape=deltas(from,to)
  const body=JSON.stringify(canonical(to))
  requireState(Buffer.byteLength(body)<=51200,'POWER_TEMPLATE_INLINE_LIMIT')
  const find=async()=>{
    const sets=await pages(request,'cloudformation','list-change-sets',{StackName:stackId},'Summaries')
    requireState(!sets.some(row=>row.ChangeSetName!==token && (row.ExecutionStatus==='AVAILABLE'||['CREATE_PENDING','CREATE_IN_PROGRESS'].includes(row.Status))),
      'POWER_OTHER_CHANGE_SET_PENDING')
    return sets.find(row=>row.ChangeSetName===token)?.ChangeSetId
  }
  let id=await find()
  if (!id) {
    const params=original.parameterKeys.map(ParameterKey=>own(overrides,ParameterKey)?{ParameterKey,ParameterValue:overrides[ParameterKey]}:{ParameterKey,UsePreviousValue:true})
    await record(key+'-create','cloudformation','create-change-set',{StackName:stackId,ChangeSetName:token,ChangeSetType:'UPDATE',
      ClientToken:token+'-create',TemplateBody:body,Tags:original.stackTags,Parameters:params,IncludeNestedStacks:false,ImportExistingResources:false})
      .catch(error=>{ if (!io.unknown(error)) throw error })
    id=await io.wait(find,'POWER_CHANGE_SET_ID_UNCONFIRMED')
  }
  requireState(id.startsWith(arn(materials.scope,'cloudformation','changeSet/'+token+'/')), 'POWER_CHANGE_SET_IDENTITY')
  const described=await io.wait(async()=>{
    const state=await request('cloudformation','describe-change-set',{StackName:stackId,ChangeSetName:id})
    requireState(state.Status!=='FAILED','POWER_CHANGE_SET_REJECTED')
    return state.Status==='CREATE_COMPLETE' ? state : null
  },'POWER_CHANGE_SET_NOT_READY')
  requireState(described.ChangeSetId===id && described.StackId===stackId && tagMap(described.Tags) && hash(tagMap(described.Tags))===original.tagHash &&
    !described.NextToken && !described.DeploymentMode && !described.ParentChangeSetId && !described.RootChangeSetId &&
    !described.IncludeNestedStacks && !described.ImportExistingResources && !described.Capabilities?.length &&
    (!described.DeploymentConfig || [undefined,'STANDARD'].includes(described.DeploymentConfig.Mode) && !described.DeploymentConfig.DisableRollback) &&
    described.ExecutionStatus==='AVAILABLE', 'POWER_CHANGE_SET_SCOPE_OR_MODE')
  const params=described.Parameters ?? []
  requireState(same(sorted(params.map(row=>row.ParameterKey)),original.parameterKeys) && params.every(row=>
    own(overrides,row.ParameterKey)?row.ParameterValue===overrides[row.ParameterKey] && !row.UsePreviousValue:
      row.UsePreviousValue===true || original.parameterHashes[row.ParameterKey]===hash(row.ParameterValue ?? null)), 'POWER_CHANGE_SET_PARAMETER_DRIFT')
  const changes=described.Changes ?? []
  requireState(same(sorted(changes.map(row=>row.ResourceChange?.LogicalResourceId)),sorted(Object.keys(shape))) &&
    changes.every(({Type,ResourceChange:r})=>Type==='Resource' && shape[r.LogicalResourceId]?.action===r.Action &&
      shape[r.LogicalResourceId].type===r.ResourceType && !['Retain','Snapshot'].includes(r.PolicyAction)), 'POWER_CHANGE_SET_UNAPPROVED_DIFF')
  const { TemplateBody }=await request('cloudformation','get-template',{StackName:stackId,ChangeSetName:id,TemplateStage:'Original'})
  requireState(hash(typeof TemplateBody==='string'?JSON.parse(TemplateBody):TemplateBody)===hash(to),'POWER_CHANGE_SET_TEMPLATE_DRIFT')
  const fresh=await read()
  requireState(fresh?.lastUpdatedAt===before.lastUpdatedAt && fresh.templateSha256===before.templateSha256 &&
    same(fresh.parameterHashes,before.parameterHashes), 'POWER_STACK_CHANGED_BEFORE_EXECUTE')
  await record(key+'-execute','cloudformation','execute-change-set',{StackName:stackId,ChangeSetName:id,ClientRequestToken:token+'-execute',DisableRollback:false})
    .catch(error=>{ if (!io.unknown(error)) throw error })
  await io.wait(async()=>desired(await read()),'POWER_CF_UPDATE_UNCONFIRMED')
}
