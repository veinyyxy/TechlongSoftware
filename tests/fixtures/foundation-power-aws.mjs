import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { hash, tagMap } from '../../ops/temporary-idle/environment-cfn.mjs'
import { readPermanentTarget } from '../../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { initializationReadback } from '../../ops/platform-hosting-deploy-v1/platform-web-release.mjs'
import { arn, edgeIds } from '../../ops/temporary-idle/foundation-power-inventory.mjs'
import { imports } from '../../ops/temporary-idle/foundation-power-cfn.mjs'
import { AwsEcsCellPlanOnlyDriver } from '../../lib/deployments/drivers/aws-ecs-cell.ts'
import { firstOnboardingExpressNames } from '../../lib/deployments/first-onboarding.ts'
import { renderFirstOnboardingExpectation } from '../../lib/deployments/execution/single-tenant-workload-strategy.ts'
import { verifySharedTenantMediaRoleObservation, sharedTenantMediaTaskRoleArn, sharedTenantMediaTaskPolicy,
  sharedTenantMediaTaskTrustPolicy } from '../../lib/deployments/execution/first-open-shared-media-access.ts'
import { renderPermanentSharedEnvironment, renderPermanentSharedWeb } from '../../ops/aws-sandbox/first-open-shared-install-candidate.mjs'
import { planFirstOpenRds0014 } from '../../scripts/apply-reviewed-first-open-rds-0014.ts'

const uuid = n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const plain = (Type,Properties={})=>({Type,Properties})
const ref = Ref=>({Ref})
const get = (id,key)=>({'Fn::GetAtt':[id,key]})
const imp = name=>({'Fn::ImportValue':name})
const error = (providerCode,providerDetail)=>Object.assign(Error('AWS_REQUEST_UNCONFIRMED'),{providerCode,providerDetail})
function routeAudit(scope,zone,comment,action,record,time) {
  return {CloudTrailEvent:JSON.stringify({eventID:'fixture-'+time,eventSource:'route53.amazonaws.com',eventName:'ChangeResourceRecordSets',
    recipientAccountId:scope.account,eventTime:new Date(time).toISOString(),userIdentity:{arn:scope.principalArn},requestParameters:{hostedZoneId:zone,
      changeBatch:{comment,changes:[{action,resourceRecordSet:{name:record.Name,type:record.Type,aliasTarget:{dnsName:record.AliasTarget.DNSName,
        hostedZoneId:record.AliasTarget.HostedZoneId,evaluateTargetHealth:record.AliasTarget.EvaluateTargetHealth}}}]}}})}
}
const body = async path=>JSON.parse(await readFile(path,'utf8'))
const fixturePath = directory=>join(directory,'synthetic-aws.json')
export const readPowerFixture = directory=>body(fixturePath(directory))
export async function writePowerFixture(directory,state) {
  const path=fixturePath(directory), temp=path+'.'+process.pid+'.tmp'
  await writeFile(temp,JSON.stringify(state))
  await rename(temp,path)
}

async function renderTenant({scope,names,raw,image,webSecurity,albSecurity,tenantSecurity,pin,i,listener,alb,zoneId}) {
  const {account,region}=scope, cellKey=names.cellCluster, tenantHostname=`tenant-${i}.${raw.edge.tenantDomain}`
  const appInstanceId='app_'+String(i+1).repeat(24), workspaceId='wsp_fixture'+i,deploymentId='dep_fixture'+i
  const role=name=>`arn:aws:iam::${account}:role/${name}`
  const ingress={topology:'shared-private-management-v1',controlPort:9443,webSecurityGroupId:webSecurity, albSecurityGroupId:albSecurity,
    tenantSecurityGroupId:tenantSecurity,vpcId:raw.network.vpcId,clusterArn:arn(scope,'ecs','cluster/'+cellKey),albArn:alb,
    httpsListenerArn:listener,dnsName:`alb-1.${region}.elb.amazonaws.com`,canonicalHostedZoneId:zoneId,
    webTargetGroupArn:arn(scope,'elasticloadbalancing','targetgroup/platform/0000000000000042')}
  const control=pin('public-key','pem'), environmentId='env_fixture', tenantRepository=image.split('@')[0].replace(/\/web$/,'/tenant')
  const tenantImage=tenantRepository+'@sha256:'+'b'.repeat(64)
  const portable={account,region,environmentId,environmentKey:scope.environment,cellKey,tenantDomain:raw.edge.tenantDomain,
    platformHost:raw.edge.domain,tenantStackPrefix:raw.prefix+'-',tenantImage,mediaBucket:raw.prefix+'-media-fixture',tenantMediaRolePrefix:'FixtureTenant-',
    controlPublicKey:control,ingress,tenantExecutionRoleArn:role('fixture-execution'),provisionerRoleArn:role('fixture-provisioner'),
    cloudFormationRoleArn:role('fixture-cfn')}
  const environment={id:environmentId,key:scope.environment,kind:'aws_sandbox',driver:'aws_ecs_cell',expectedAccountId:account,
    region,cellKey,baseDomain:portable.tenantDomain,status:'active',applyEnabled:false,policy:{firstOpenEnvironment:portable,
      maxTaskCount:1,budgetLimitCents:5000,ttlSeconds:7200,logRetentionDays:1}}
  const seed={appInstanceId,workspaceId,productId:'prd_fixture',planId:'plan_fixture',subscriptionId:'sub_fixture',
    tenantKey:'fixture-'+i,deploymentProfileKey:'standard-v1',region,cellKey}
  const plan=new AwsEcsCellPlanOnlyDriver({mode:'aws_sandbox',region,cellKey}).buildPlan(seed)
  Object.assign(plan.resources.tenant.database,await firstOnboardingExpressNames({...seed,environmentId}))
  const publicSubnetIds=['subnet-11111111','subnet-22222222'], runtimeSecretName=`techlong/${scope.environment}/tenant/fixture-${i}/runtime/g1`
  const application=pin('runtime','database_url');application.arn=arn(scope,'secretsmanager','secret:'+runtimeSecretName+'-abc123')
  const tenantStackParameters={ClusterName:cellKey,VpcId:ingress.vpcId,SubnetIds:publicSubnetIds.join(','),TaskSecurityGroupId:tenantSecurity,
    HttpsListenerArn:listener,TaskExecutionRoleArn:portable.tenantExecutionRoleArn,ControlPublicKeyValueFrom:control.arn,
    ControlIssuer:`https://${raw.edge.domain}`,StripePublishableKey:'pk_test_'+'x'.repeat(20)}
  const mediaAccess=await verifySharedTenantMediaRoleObservation(appInstanceId,{roleArn:sharedTenantMediaTaskRoleArn(appInstanceId,portable),
    roleId:'AROA'+'A'.repeat(17),trustPolicy:sharedTenantMediaTaskTrustPolicy(portable),inlinePolicy:sharedTenantMediaTaskPolicy(appInstanceId,portable),
    inlinePolicyNames:['TenantFiles'],attachedPolicyArns:[]},portable)
  return renderFirstOnboardingExpectation({deploymentId,resourceGeneration:1,externalOperation:{epoch:1,intent:'provision',ownerDeploymentId:deploymentId,
    operationHash:'c'.repeat(64),marker:`tl_epoch_${'d'.repeat(24)}_g1_e1`,state:'active'},plan,environment,tenantHostname,imageUri:tenantImage,
    listenerPriority:100+i*3,activeCellCount:1,activeTenantCount:i,requestedAt:1_800_000_000_000,runtimeSecretRef:application.arn,runtimeSecretName},
  {environment,binding:{status:'active',environmentId,tenantStackParameters,workerRoleArn:portable.provisionerRoleArn,
    cloudFormationRoleArn:portable.cloudFormationRoleArn},appInstance:{id:appInstanceId},deployment:{id:deploymentId,artifactRef:tenantImage}},
  tenantImage,undefined,undefined,{application,control,ingress,publicSubnetIds,permanent:true,
    persistence:{bucket:portable.mediaBucket,keyPrefix:`tenants/${appInstanceId}/`,mediaAccess,providerVariable:'IMAGE_STORAGE_PROVIDER',
      bucketVariable:'IMAGE_S3_BUCKET',verificationSha256:'a'.repeat(64),mediaPublicBaseUrl:'https://fixture.cloudfront.net'}},'exec_'+'e'.repeat(32))
}

export async function powerFixture(directory,{second=false,tenants=0,alreadyStopped=false,scheduled=false,scaling=true,replicas=1,compat=false}={}) {
  const region=second?'eu-west-1':'ca-central-1', account=second?'123456789012':'111222333444', prefix=second?'beech':'spruce'
  const zones=[region+'a',region+'b'], zoneName=prefix+'.example.test', domain='console.'+zoneName
  const vpcId='vpc-12345678', id=prefix+'-control-pg16', host=`${id}.fixture.${region}.rds.amazonaws.com`, kms=`arn:aws:kms:${region}:${account}:key/${uuid(9)}`
  const image=`${account}.dkr.ecr.${region}.amazonaws.com/${prefix}/web@sha256:${'a'.repeat(64)}`
  const principalArn=`arn:aws:iam::${account}:user/${prefix}-operator`, principalId='AIDA00000000000000001'
  const apps=zones.map((availabilityZone,n)=>({availabilityZone,cidrBlock:`10.12.${n+1}.0/24`}))
  const dbnets=zones.map((availabilityZone,n)=>({availabilityZone,cidrBlock:`10.12.${n+10}.0/24`}))
  const pin=(name,jsonKey)=>({arn:`arn:aws:secretsmanager:${region}:${account}:secret:${prefix}/${name}-abcde1`,versionId:uuid(3),jsonKey})
  const raw={schema:'techlong/platform-deployment-target/v1',mode:'install',prefix,environment:prefix,account,region,
    principalArn,principalId,repository:prefix+'/web',coordinationTableId:uuid(5),roles:{webExecution:`arn:aws:iam::${account}:role/${prefix}-web`},
    edge:{zoneName,domain,tenantDomain:'tenants.'+zoneName,hostedZoneId:'ZPORTABLE12',certificateArn:`arn:aws:acm:${region}:${account}:certificate/${uuid(7)}`},
    rds:{identifier:id,kmsKeyArn:kms,ca:{sha256:'a'.repeat(64),pin:pin('rds-ca','pem')}},
    network:{vpcId,internetGatewayId:'igw-12345678',vpcCidr:'10.12.0.0/16',zones,publicSubnets:apps,databaseSubnets:dbnets},
    release:{image,sourceCommit:'e'.repeat(40)},control:{host,database:'techlong_control',logins:{
      web:{...pin('web','database_url'),role:'techlong_platform_web_acceptance_v1'},
      stripe:{...pin('stripe','database_url'),role:'techlong_sandbox_first_purchase_webhook'},
    }}}
  const parsed=readPermanentTarget(raw), {scope,names,owner}=parsed
  raw.mode='update'
  raw.stackIds={platform:arn(scope,'cloudformation',`stack/${names.platform}/${uuid(1)}`),cell:arn(scope,'cloudformation',`stack/${names.cell}/${uuid(2)}`)}
  const taskFamily=names.taskFamily, taskId=arn(scope,'ecs',`task-definition/${taskFamily}:1`), serviceId=arn(scope,'ecs',`service/${names.cluster}/${names.service}`)
  const albSecurity='sg-11111111', tenantSecurity='sg-22222222', dbSecurity='sg-33333333', webSecurity='sg-44444444'
  const resolver=key=>names.exports+key
  let web={ Resources:{ Cluster:plain('AWS::ECS::Cluster',{ClusterName:names.cluster}),
    FirstOpenPostgresDatabase:plain('AWS::RDS::DBInstance',{DBInstanceIdentifier:id}),
    FirstOpenPostgresSecurityGroup:plain('AWS::EC2::SecurityGroup'),FirstOpenSharedAlbSecurityGroup:plain('AWS::EC2::SecurityGroup'),
    FirstOpenSharedTenantSecurityGroup:plain('AWS::EC2::SecurityGroup'), FirstOpenPlatformWebSecurityGroup:plain('AWS::EC2::SecurityGroup'),
    FirstOpenSharedApplicationSubnetA:plain('AWS::EC2::Subnet'),FirstOpenSharedApplicationSubnetB:plain('AWS::EC2::Subnet'),
    FirstOpenSharedTenantFiles:plain('AWS::S3::Bucket'),
    FirstOpenSharedS3Gateway:plain('AWS::EC2::VPCEndpoint'), FirstOpenSharedTenantMediaDistribution:plain('AWS::CloudFront::Distribution'),
    [edgeIds.alb]:plain('AWS::ElasticLoadBalancingV2::LoadBalancer',{Name:names.alb}),
    [edgeIds.listener]:plain('AWS::ElasticLoadBalancingV2::Listener',{Port:443,Protocol:'HTTPS',LoadBalancerArn:ref(edgeIds.alb)}),
    [edgeIds.group]:plain('AWS::ElasticLoadBalancingV2::TargetGroup',{VpcId:vpcId}),
    [edgeIds.rule]:plain('AWS::ElasticLoadBalancingV2::ListenerRule',{Host:domain,Priority:1,ListenerArn:ref(edgeIds.listener),
      Actions:[{Type:'forward',TargetGroupArn:ref(edgeIds.group)}]}),
    [edgeIds.dns]:plain('AWS::Route53::RecordSet',{Name:domain,Type:'A',HostedZoneId:raw.edge.hostedZoneId,
      AliasTarget:{DNSName:get(edgeIds.alb,'DNSName'),HostedZoneId:get(edgeIds.alb,'CanonicalHostedZoneID'),EvaluateTargetHealth:true}}),
    TaskDefinition:plain('AWS::ECS::TaskDefinition',{Family:taskFamily,Cpu:'512',Memory:'1024',ExecutionRoleArn:raw.roles.webExecution,ContainerDefinitions:[{
      Name:'web',Image:image,Environment:[{Name:'TECHLONG_FIRST_OPEN_WEB_CHILD_ENABLED',Value:'false'}],
      Secrets:[{Name:'DATABASE_URL',ValueFrom:pin('web','database_url').arn+':database_url::'+uuid(3)}],
    }]}),Service:plain('AWS::ECS::Service',{ServiceName:names.service,DesiredCount:alreadyStopped?0:replicas,Cluster:ref('Cluster'),
      TaskDefinition:ref('TaskDefinition'),LoadBalancers:[{TargetGroupArn:ref(edgeIds.group)}]}),
  },Outputs:Object.fromEntries(Object.entries({FirstOpenSharedAlbArn:ref(edgeIds.alb),FirstOpenSharedAlbDnsName:get(edgeIds.alb,'DNSName'),
    FirstOpenSharedAlbCanonicalHostedZoneId:get(edgeIds.alb,'CanonicalHostedZoneID'),FirstOpenSharedHttpsListenerArn:ref(edgeIds.listener),
    FirstOpenSharedWebTargetGroupArn:ref(edgeIds.group)}).map(([key,Value])=>[key,{Value,Export:{Name:resolver(key)}}]))}
  let cell={Resources:{CellCluster:plain('AWS::ECS::Cluster',{ClusterName:names.cellCluster})},
    Outputs:Object.fromEntries(Object.keys(web.Outputs).map(name=>[name,{Value:imp(resolver(name))}]))}
  let foundationPlatform
  if(compat) {
    const target=readPermanentTarget(raw),network={...target.network,dnsSupport:true,dnsHostnames:true,existingSubnets:[],gatewayEndpoints:{s3:{mode:'add',exactEndpointAbsent:true,
      readbackSha256:'a'.repeat(64),serviceName:`com.amazonaws.${region}.s3`,vpcId},dynamodb:{mode:'add',exactEndpointAbsent:true,
      readbackSha256:'b'.repeat(64),serviceName:`com.amazonaws.${region}.dynamodb`,vpcId}}}
    const foundation=renderPermanentSharedEnvironment(target,network)
    web=renderPermanentSharedWeb(target,{rds:{host}},foundation,raw.release,raw.control)
    cell=foundation.cell
    foundationPlatform=foundation.platform
  }
  const tags=[{Key:'TechlongPlatformOwner',Value:owner},{Key:'Environment',Value:scope.environment}]
  function stack(side,name,stackId,template,params={},extra=[]) { return {side,name,id:stackId,template,params,tags:side==='tenant'?extra:tags,generation:1} }
  const objects=[stack('platform',names.platform,raw.stackIds.platform,web),stack('cell',names.cell,raw.stackIds.cell,cell)]
  const platform=objects[0],clock=Date.parse('2026-12-15T12:00:00Z')
  const scheduleGroup=prefix+'-compute',scheduleName=prefix+'-compute-schedule'
  if(scheduled)web.Resources.ComputeSchedule={Type:'AWS::Scheduler::Schedule',Properties:{Name:scheduleName,GroupName:scheduleGroup}}
  const externalAliases=[],trail=[],creationEvents=[]
  for(let i=0;i<tenants;i++) {
    const edge={scope,names}, listener=resource(edge,platform,edgeIds.listener), alb=resource(edge,platform,edgeIds.alb)
    const rendered=await renderTenant({scope,names,raw,image,webSecurity,albSecurity,tenantSecurity,pin,i,listener,alb,zoneId:'ZALB1'})
    const id=arn(scope,'cloudformation',`stack/${rendered.stackName}/${uuid(i+10)}`)
    objects.push(stack('tenant',rendered.stackName,id,rendered.template,rendered.parameters,
      Object.entries(rendered.tags).map(([Key,Value])=>({Key,Value}))))
    const record={Name:rendered.parameters.TenantHostname+'.',Type:'A',AliasTarget:{DNSName:`dualstack.alb-1.${region}.elb.amazonaws.com.`,
      HostedZoneId:'ZALB1',EvaluateTargetHealth:false}}
    externalAliases.push(record)
    trail.push(routeAudit(scope,raw.edge.hostedZoneId,'Reviewed first Express acceptance; create exact absent name only','CREATE',record,clock+i))
    creationEvents.push({StackId:id,PhysicalResourceId:id,ResourceType:'AWS::CloudFormation::Stack',ResourceStatus:'CREATE_COMPLETE',
      ClientRequestToken:'express-workload-'+'a'.repeat(64),Timestamp:new Date(clock-5000+i).toISOString()})
  }
  const readiness={scope,stackId:raw.stackIds.platform,
    instance:{identifier:id,resourceId:'db-'+'A'.repeat(20),host,port:5432,engineVersion:'16.14'},
    database:'techlong_control',initialization:{webDeploymentAllowed:true},deploymentEnvironment:{cellKey:names.cellCluster}}
  const control={scope,stackIds:raw.stackIds,rds:{...readiness.instance,database:readiness.database}}
  const preparation={account,region,owner:'synthetic-preparation',resources:{vpc:{id:vpcId}}}
  if(compat) {
    const migrationBinding={host,databaseOid:'16414',migratorRoleOid:'17734',approvedUntil:'2027-12-31T12:00:00.000Z'}
    const {plan,planSha256}=await planFirstOpenRds0014(migrationBinding,{region,instanceId:id,caSha256:raw.rds.ca.sha256})
    Object.assign(readiness,{schema:'techlong/platform-control-readiness/v1',scope:{account,region,environment:scope.environment,stackName:scope.stackName},
      logins:raw.control.logins,migrationBinding,migration:{outcome:'applied',planSha256,migration:[plan.migration.filename,plan.migration.checksum]},
      evidence:{databaseSwitchSha256:'c'.repeat(64),migration0014ReadbackSha256:'d'.repeat(64),secretBindingsSha256:hash(raw.control.logins)},
      record:{workspaceId:'wsp_fixture',orderId:'ord_fixture',orderStatus:'draft',paymentRecordId:'pay_fixture',paymentStatus:'pending',amount:100,currency:'CAD'}})
    Object.assign(preparation,{schema:'techlong/platform-foundation-preparation/v2',owner:hash([account,region,scope.environment,scope.stackName]),resources:{
      vpc:{id:vpcId,cidr:raw.network.vpcCidr,ownership:'shared',origin:'reused'},internetGateway:{id:raw.network.internetGatewayId,vpcId,ownership:'shared',origin:'reused'},
      hostedZone:{id:raw.edge.hostedZoneId,ownership:'shared'},certificate:{id:raw.edge.certificateArn,ownership:'shared'},
      rdsCa:{id:raw.rds.ca.pin.arn,versionId:raw.rds.ca.pin.versionId,sha256:raw.rds.ca.sha256,ownership:'shared'},
    }})
  }
  const config={target:raw,scope,coordinationTableId:raw.coordinationTableId,foundationPreparation:preparation}
  const webConfig={...config,controlReceipt:readiness}
  const stage=(side,kind,template,action)=>({ side,kind,name:names[side],target:template,targetSha256:hash(template),image,...(action&&{action}) })
  const foundationPlan={schema:'techlong/platform-operation/v1',scope,operation:'deploy',details:{foundation:{stacks:
    compat?[stage('platform','environment',foundationPlatform,'create'),stage('cell','environment',cell,'create')]:[stage('cell','environment',cell)]}}}
  const webPlan={...foundationPlan,details:{...foundationPlan.details,web:stage('platform','web',web,'update')}}
  const recovered={ok:true,outcome:'WEB_ACCEPTANCE_RECOVERED',approval:hash(webPlan),webWrites:0,website:{verified:true},
    runtime:{verified:true,stackId:raw.stackIds.platform,serviceArn:serviceId,taskDefinitionArn:taskId,domain,imageDigest:image.split('@')[1],rdsResourceId:readiness.instance.resourceId}}
  await mkdir(join(directory,'evidence'),{recursive:true})
  const files={'target.json':raw,'deploy.json':config,'deploy-web.json':webConfig,'foundation-prepare.receipt.json':preparation,
    'foundation-control.receipt.json':control,'control-readiness.json':readiness,'foundation.plan.json':foundationPlan,'web.plan.json':webPlan,
    'foundation-web-release.receipt.json':{scope,readinessSha256:hash(initializationReadback(readiness)),...raw.release},
    [`evidence/${hash(webPlan)}-web-acceptance-recovered.json`]:recovered,
    [`evidence/${hash(webPlan)}-result-${uuid(2)}.json`]:{scope,approval:hash(webPlan),result:{ok:false,outcome:'RESULT_UNCONFIRMED'}}}
  if(compat) for(const approved of [foundationPlan,webPlan]) files[`evidence/${hash(approved)}-result-${uuid(9)}.json`]={scope,operation:'deploy',
    approval:hash(approved),result:{writes:2,environment:{ready:true,stackId:raw.stackIds.platform,cellStackId:raw.stackIds.cell}}}
  for(const [name,value] of Object.entries(files)) await writeFile(join(directory,name),JSON.stringify(value))
  const state={scope,target:raw,names,objects,calls:[],clock,compat,actor:{Account:account,Arn:principalArn,UserId:principalId},
    db:{DBInstanceIdentifier:id,DBInstanceArn:arn(scope,'rds','db:'+id),DbiResourceId:readiness.instance.resourceId,
      Endpoint:{Address:host,Port:5432}, Engine:'postgres',EngineVersion:'16.14', DBInstanceStatus:alreadyStopped?'stopped':'available',
      AutomaticRestartTime:alreadyStopped ? new Date(clock+7*86400000).toISOString():null, DBSubnetGroup:{VpcId:vpcId}, VpcSecurityGroups:[{VpcSecurityGroupId:dbSecurity}],
      StorageEncrypted:true, KmsKeyId:kms, DeletionProtection:true, PubliclyAccessible:false, DBInstanceClass:'db.t4g.micro',StorageType:'gp3',AllocatedStorage:20,
      DBName:'techlong_control',...compat&&{DBSubnetGroup:{VpcId:vpcId,DBSubnetGroupName:'cfn-postgres-subnet-group'},
        VpcSecurityGroups:[{VpcSecurityGroupId:dbSecurity,Status:'active'}]}},
    tags,ids:{albSecurity,tenantSecurity,dbSecurity,webSecurity},scales:{},desired:{},events:creationEvents,cfn:{},lock:null,externalImports:[],externalAliases,trail,
    scheduleTags:[{Key:'TechlongPlatformOwner',Value:owner},{Key:'TechlongPowerStackId',Value:raw.stackIds.platform},
      {Key:'TechlongPowerControl',Value:'ecs-compute'}],
    schedule:scheduled?{Name:scheduleName,GroupName:scheduleGroup,State:'ENABLED',Arn:arn(scope,'scheduler',`schedule/${scheduleGroup}/${scheduleName}`),
      ScheduleExpression:'rate(8 hours)',Target:{Arn:arn(scope,'ecs','cluster/'+names.cluster),EcsParameters:{TaskDefinitionArn:taskId}},FlexibleTimeWindow:{Mode:'OFF'}}:null}
  if(scaling) {const k=`service/${names.cluster}/${names.service}`;state.scales[k]={ResourceId:k,ServiceNamespace:'ecs',ScalableDimension:'ecs:service:DesiredCount',MinCapacity:alreadyStopped?0:1,MaxCapacity:5,
    SuspendedState:{DynamicScalingInSuspended:false,DynamicScalingOutSuspended:false,ScheduledScalingSuspended:false}}}
  await writePowerFixture(directory,state)
  return {files,state}
}

const board=state=>state.objects[0]
function resource(state,stack,id) {
  const r=stack.template.Resources[id], {scope,names}=state
  assert.ok(r,`${stack.name} ${id}`)
  if(id===edgeIds.alb) return arn(scope,'elasticloadbalancing',`loadbalancer/app/${names.alb}/${String(stack.generation).padStart(16,'0')}`)
  if(id===edgeIds.listener) return arn(scope,'elasticloadbalancing',`listener/app/${names.alb}/${String(stack.generation).padStart(16,'0')}/0000000000000443`)
  if(r.Type.endsWith('::ListenerRule')) return arn(scope,'elasticloadbalancing',`listener-rule/app/${names.alb}/${board(state).generation}/443/${stack.name}-${id}`)
  if(r.Type.endsWith('::TargetGroup')) return arn(scope,'elasticloadbalancing',`targetgroup/${stack.name}/42`)
  if(r.Type==='AWS::ECS::Cluster') return arn(scope,'ecs','cluster/'+r.Properties.ClusterName)
  if(r.Type==='AWS::Scheduler::Schedule')return r.Properties.Name
  if(r.Type==='AWS::ECS::TaskDefinition') return arn(scope,'ecs',`task-definition/${r.Properties.Family}:1`)
  if(r.Type==='AWS::ECS::Service') return arn(scope,'ecs',`service/${stack.side==='tenant'?names.cellCluster:names.cluster}/${r.Properties.ServiceName}`)
  if(id==='FirstOpenSharedTenantFiles')return names.mediaBucket
  if(id==='FirstOpenSharedTenantMediaDistribution')return 'E1FIXTURE123'
  if(id==='FirstOpenSharedTenantMediaViewer')return names.mediaViewer
  if(id==='FirstOpenSharedTenantMediaOrigin')return 'E2FIXTURE123'
  if(['AWS::EC2::SecurityGroupIngress','AWS::EC2::SecurityGroupEgress'].includes(r.Type))
    return 'sgr-'+String(Object.keys(stack.template.Resources).filter(key=>/^AWS::EC2::SecurityGroup(?:Ingress|Egress)$/.test(stack.template.Resources[key].Type))
      .sort().indexOf(id)+11).padStart(17,'0')
  if(id==='FirstOpenPostgresDatabase')return state.db.DBInstanceIdentifier
  if(id==='FirstOpenPostgresSecurityGroup')return state.ids.dbSecurity
  if(id==='FirstOpenSharedAlbSecurityGroup')return state.ids.albSecurity
  if(id==='FirstOpenSharedTenantSecurityGroup')return state.ids.tenantSecurity
  if(id==='FirstOpenPlatformWebSecurityGroup')return state.ids.webSecurity
  if(id==='FirstOpenSharedApplicationSubnetA')return 'subnet-11111111'
  if(id==='FirstOpenSharedApplicationSubnetB')return 'subnet-22222222'
  if(id==='FirstOpenSharedRdsSubnetA')return 'subnet-33333333'
  if(id==='FirstOpenSharedRdsSubnetB')return 'subnet-44444444'
  if(id==='FirstOpenSharedApplicationRouteTable')return 'rtb-11111111'
  if(id==='FirstOpenSharedRdsRouteTable')return 'rtb-22222222'
  if(id==='FirstOpenSharedS3Gateway')return 'vpce-11111111'
  if(id==='FirstOpenSharedDynamoDbGateway')return 'vpce-22222222'
  if(id==='FirstOpenPostgresSubnetGroup')return 'cfn-postgres-subnet-group'
  if(id==='FirstOpenPostgresParameters')return 'cfn-postgres-parameters'
  return stack.name+'-'+id
}

const dns=state=>`alb-${board(state).generation}.${state.scope.region}.elb.amazonaws.com`
const zone=state=>'ZALB'+board(state).generation
function value(state,stack,v) {
  if(!v||typeof v!=='object')return v
  if(Array.isArray(v))return v.map(row=>value(state,stack,row))
  if(v.Ref)return stack.params[v.Ref]??resource(state,stack,v.Ref)
  if(v['Fn::GetAtt']) {
    const [id,key]=v['Fn::GetAtt']
    return key==='DNSName'?dns(state):key==='CanonicalHostedZoneID'?zone(state):key==='DomainName'?'dfixture.cloudfront.net':
      key==='DbiResourceId'?state.db.DbiResourceId:key==='Endpoint.Address'?state.db.Endpoint.Address:
      key==='Endpoint.Port'?String(state.db.Endpoint.Port):resource(state,stack,id)
  }
  if(v['Fn::Sub'])return v['Fn::Sub'].replace(/\$\{([^}]+)\}/g,(_,key)=>{
    const dot=key.indexOf('.')
    return dot>0?value(state,stack,{'Fn::GetAtt':[key.slice(0,dot),key.slice(dot+1)]}):stack.params[key]??resource(state,stack,key)
  })
  if(v['Fn::Split'])return value(state,stack,v['Fn::Split'][1]).split(v['Fn::Split'][0])
  if(v['Fn::Join'])return value(state,stack,v['Fn::Join'][1]).join(v['Fn::Join'][0])
  if(v['Fn::ImportValue']) {
    const platform=board(state), row=Object.values(platform.template.Outputs).find(item=>item.Export?.Name===v['Fn::ImportValue'])
    assert.ok(row,`broken export ${v['Fn::ImportValue']}`);return value(state,platform,row.Value)
  }
  return Object.fromEntries(Object.entries(v).map(([key,item])=>[key,value(state,stack,item)]))
}

function serviceRows(state) {
  const rows=[]
  for(const stack of state.objects) for(const [id,r] of Object.entries(stack.template.Resources).filter(([,r])=>r.Type==='AWS::ECS::Service')) {
    const props=value(state,stack,r.Properties),serviceArn=resource(state,stack,id), count=state.desired[serviceArn]??props.DesiredCount
    rows.push({serviceArn,serviceName:props.ServiceName, taskDefinition:props.TaskDefinition,
      clusterArn:props.Cluster.startsWith('arn:')?props.Cluster:arn(state.scope,'ecs','cluster/'+props.Cluster),
      launchType:props.CapacityProviderStrategy?undefined:'FARGATE',capacityProviderStrategy:props.CapacityProviderStrategy?.map(({CapacityProvider,Base,Weight})=>
        ({capacityProvider:CapacityProvider,base:Base,weight:Weight})),status:'ACTIVE',schedulingStrategy:'REPLICA',deploymentController:{type:'ECS'},
      tags:[...(state.omitSystemTags?[]:[{key:'aws:cloudformation:stack-id',value:stack.id}]),...(props.Tags??[]).map(({Key,Value})=>({key:Key,value:Value}))],
      desiredCount:count,runningCount:count,pendingCount:0,deployments:[{rolloutState:'COMPLETED'}],
      loadBalancers:props.LoadBalancers.map(row=>({targetGroupArn:row.TargetGroupArn})),
      networkConfiguration:{awsvpcConfiguration:{assignPublicIp:'ENABLED',subnets:['subnet-11111111','subnet-22222222'],
        securityGroups:[state.ids[stack.side==='tenant'?'tenantSecurity':'webSecurity']]}},platformVersion:'1.4.0'})
  }
  return rows
}

const taskIp=(state,row,index)=>`10.12.${serviceRows(state).findIndex(service=>service.serviceArn===row.serviceArn)+20}.${index+5}`

export async function createFoundationPowerOffline({directory}) {
  const state=await readPowerFixture(directory), persist=()=>writePowerFixture(directory,state)
  function answer(service,action,input) {
    const op=service+':'+action, p=board(state), {scope}=state
    const stack=state.objects.find(row=>[row.id,row.name].includes(input.StackName))
    const set=Object.values(state.cfn).find(row=>row.ChangeSetId===input.ChangeSetName)
    const {network,edge}=state.target
    const zones=network.zones
    const subnetRows=zones.flatMap((AvailabilityZone,i)=>['Application','Rds'].filter(g=>p.template.Resources[`FirstOpenShared${g}Subnet${i===0?'A':'B'}`])
      .map(g=>({SubnetId:resource(state,p,`FirstOpenShared${g}Subnet${i===0?'A':'B'}`),AvailabilityZone, VpcId:network.vpcId, OwnerId:scope.account,
        State:'available',CidrBlock:(g==='Application'?network.publicSubnets:network.databaseSubnets)[i].cidrBlock,MapPublicIpOnLaunch:g==='Application'})))
    switch(op) {
      case 'sts:get-caller-identity': return state.actor
      case 'dynamodb:describe-table':return {Table:{TableArn:arn(scope,'dynamodb','table/'+scope.coordinationTable),TableId:state.target.coordinationTableId,
        TableStatus:'ACTIVE',KeySchema:[{AttributeName:'operationKey',KeyType:'HASH'}]}}
      case 'dynamodb:get-item': return state.lock?{Item:state.lock}:{}
      case 'dynamodb:put-item':
        assert.equal(input.ConditionExpression,'attribute_not_exists(operationKey)')
        if(state.lockRace) {state.lock=state.lockRace;delete state.lockRace}
        if(state.lock)throw error('ConditionalCheckFailedException')
        state.lock=input.Item;return {}
      case 'dynamodb:delete-item': {
        const values=input.ExpressionAttributeValues
        if(!state.lock || values[':owner'].S!==state.lock.owner.S || values[':approval'].S!==state.lock.approval.S ||
          values[':active'].S!==state.lock.state.S)throw error('ConditionalCheckFailedException')
        state.lock=null;return {}
      }
      case 'cloudformation:list-stacks':return {StackSummaries:state.objects.map(row=>({StackId:row.id}))}
      case 'cloudformation:describe-stacks':return {Stacks:[{StackId:state.wrongStackId?'wrong':stack.id,StackName:stack.name,StackStatus:'UPDATE_COMPLETE',
        LastUpdatedTime:new Date(state.clock+stack.generation).toISOString(),Tags:stack.tags,
        Parameters:Object.entries(stack.params).map(([ParameterKey,ParameterValue])=>({ParameterKey,ParameterValue})),
        Outputs:Object.entries(stack.template.Outputs??{}).map(([OutputKey,row])=>({OutputKey,OutputValue:value(state,stack,row.Value),ExportName:row.Export?.Name}))}]}
      case 'cloudformation:describe-stack-resource':return {StackResourceDetail:{StackId:stack.id,LogicalResourceId:input.LogicalResourceId,
        PhysicalResourceId:resource(state,stack,input.LogicalResourceId),ResourceType:stack.template.Resources[input.LogicalResourceId].Type,ResourceStatus:'UPDATE_COMPLETE'}}
      case 'cloudformation:list-stack-resources':return {StackResourceSummaries:Object.entries(stack.template.Resources).map(([LogicalResourceId,row])=>({
        LogicalResourceId,PhysicalResourceId:resource(state,stack,LogicalResourceId),ResourceType:row.Type,ResourceStatus:'UPDATE_COMPLETE'}))}
      case 'cloudformation:get-template': return {TemplateBody:JSON.stringify(set?.template??stack.template)}
      case 'cloudformation:list-imports':return {Imports:[...state.objects.filter(row=>imports(row.template).includes(input.ExportName)).map(row=>row.name),...state.externalImports]}
      case 'cloudformation:list-change-sets': return {Summaries:Object.values(state.cfn).filter(row=>row.StackId===stack.id)}
      case 'cloudformation:describe-change-set':return set
      case 'cloudformation:describe-stack-events':return {StackEvents:state.events.filter(row=>row.StackId===stack.id)}
      case 'cloudformation:create-change-set': {
        assert.equal(input.ChangeSetType,'UPDATE');assert.ok(!('RoleARN' in input))
        const template=JSON.parse(input.TemplateBody), Changes=[]
        for(const key of new Set([...Object.keys(stack.template.Resources),...Object.keys(template.Resources)])) {
          const prev=stack.template.Resources[key],next=template.Resources[key]
          if(prev&&next){assert.deepEqual(prev,next);continue}
          Changes.push({Type:'Resource',ResourceChange:{LogicalResourceId:key,ResourceType:(prev??next).Type,Action:prev?'Remove':'Add'}})
        }
        const row={ ChangeSetId:arn(scope,'cloudformation',`changeSet/${input.ChangeSetName}/${uuid(6)}`),StackId:stack.id,ChangeSetName:input.ChangeSetName,
          Status:'CREATE_COMPLETE',ExecutionStatus:'AVAILABLE',Tags:input.Tags,Changes,Parameters:input.Parameters,template,params:input.Parameters }
        state.cfn[row.ChangeSetId]=row;return {Id:row.ChangeSetId,StackId:stack.id}
      }
      case 'cloudformation:execute-change-set': {
        if(!stack.template.Resources[edgeIds.alb] && set.template.Resources[edgeIds.alb])stack.generation++
        for(const [key,row] of Object.entries(stack.template.Resources)) if(row.Type==='AWS::ECS::Service' && !set.template.Resources[key])delete state.desired[resource(state,stack,key)]
        stack.template=set.template
        for(const row of set.params)if(!row.UsePreviousValue)stack.params[row.ParameterKey]=row.ParameterValue
        set.ExecutionStatus='EXECUTE_COMPLETE';state.events.push({StackId:stack.id,PhysicalResourceId:stack.id,ResourceStatus:'UPDATE_COMPLETE',ClientRequestToken:input.ClientRequestToken})
        return {}
      }
      case 'cloudformation:delete-change-set':
        assert.equal(set.StackId,stack.id);assert.equal(set.ExecutionStatus,'AVAILABLE');delete state.cfn[set.ChangeSetId];return {}
      case 'rds:describe-db-instances':return {DBInstances:[state.db]}
      case 'rds:describe-db-engine-versions':return {DBEngineVersions:[{Engine:'postgres',EngineVersion:'16.14',Status:'available'}]}
      case 'rds:describe-db-snapshots':return {DBSnapshots:[]}
      case 'rds:describe-db-instance-automated-backups':return {DBInstanceAutomatedBackups:[]}
      case 'rds:describe-db-parameter-groups':return {DBParameterGroups:[{DBParameterGroupName:input.DBParameterGroupName,
        DBParameterGroupArn:arn(scope,'rds','pg:'+input.DBParameterGroupName)}]}
      case 'rds:describe-db-subnet-groups':{
        const name=input.DBSubnetGroupName??state.db.DBSubnetGroup.DBSubnetGroupName
        return {DBSubnetGroups:[{DBSubnetGroupName:name,DBSubnetGroupArn:arn(scope,'rds','subgrp:'+name),VpcId:network.vpcId,
          Subnets:subnetRows.filter(row=>!row.MapPublicIpOnLaunch).map(row=>({SubnetIdentifier:row.SubnetId}))}]}
      }
      case 'ram:list-resources':return {resources:[]}
      case 'backup:list-recovery-points-by-resource':return {RecoveryPoints:[]}
      case 'rds:stop-db-instance':case 'rds:start-db-instance':
        assert.equal(input.DBInstanceIdentifier,state.db.DBInstanceIdentifier)
        state.db.DBInstanceStatus=action.startsWith('stop')?'stopped':'available'
        state.db.AutomaticRestartTime=action.startsWith('stop')?new Date(state.clock+7*86400000).toISOString():null;return {}
      case 'ecs:describe-services': return {services:serviceRows(state).filter(row=>input.services.includes(row.serviceArn))}
      case 'ecs:describe-clusters':return {clusters:input.clusters.map(name=>{
        const clusterArn=name.startsWith('arn:')?name:arn(scope,'ecs','cluster/'+name)
        const services=serviceRows(state).filter(row=>row.clusterArn===clusterArn)
        return {clusterArn,clusterName:clusterArn.split('/').at(-1),status:'ACTIVE',runningTasksCount:services.reduce((n,s)=>n+s.runningCount,0),
          pendingTasksCount:0,activeServicesCount:services.length,registeredContainerInstancesCount:0}
      })}
      case 'ecs:list-services':return {serviceArns:serviceRows(state).filter(row=>row.clusterArn===input.cluster).map(row=>row.serviceArn).concat(state.foreignService??[])}
      case 'ecs:list-tasks':return {taskArns:serviceRows(state).filter(row=>row.clusterArn===input.cluster).flatMap(row=>Array.from({length:row.runningCount},
        (_,i)=>arn(scope,'ecs',`task/${row.clusterArn.split('/').at(-1)}/${row.serviceName}-${i}`)))}
      case 'ecs:describe-tasks':return {tasks:input.tasks.map(taskArn=>{
        const row=serviceRows(state).find(row=>taskArn.split('/').at(-1).startsWith(row.serviceName+'-'))
        const task=answer('ecs','describe-task-definition',{taskDefinition:row.taskDefinition}).taskDefinition
        const i=Number(taskArn.split('-').at(-1))
        return {taskArn,group:'service:'+row.serviceName,clusterArn:row.clusterArn,taskDefinitionArn:row.taskDefinition,lastStatus:'RUNNING',
          containers:task.containerDefinitions.map(container=>({name:container.name,imageDigest:state.runningDigest??container.image.split('@')[1]})),
          attachments:[{details:[{name:'networkInterfaceId',value:'eni-'+String(i+100).padStart(8,'0')},
            {name:'privateIPv4Address',value:taskIp(state,row,i)}]}]}
      })}
      case 'ecs:describe-task-definition':{
        const match=state.objects.flatMap(stack=>Object.entries(stack.template.Resources).filter(([,r])=>r.Type==='AWS::ECS::TaskDefinition')
          .map(([key,row])=>[resource(state,stack,key),value(state,stack,row.Properties)])).find(([id])=>id===input.taskDefinition)
        const props=match[1]
        return {taskDefinition:{taskDefinitionArn:input.taskDefinition,status:state.taskUnavailable?'INACTIVE':'ACTIVE',cpu:props.Cpu,memory:props.Memory,
          executionRoleArn:props.ExecutionRoleArn,taskRoleArn:props.TaskRoleArn,
          containerDefinitions:props.ContainerDefinitions.map(row=>({name:row.Name,image:row.Image,environment:(row.Environment??[]).map(({Name,Value})=>({name:Name,value:Value})),
            secrets:(row.Secrets??[]).map(({Name,ValueFrom})=>({name:Name,valueFrom:ValueFrom}))}))}}
      }
      case 'ecs:list-task-definitions':return {taskDefinitionArns:state.objects.flatMap(stack=>Object.keys(stack.template.Resources)
        .filter(key=>stack.template.Resources[key].Type==='AWS::ECS::TaskDefinition').map(key=>resource(state,stack,key)))
        .filter(id=>id.split('/').at(-1).startsWith(input.familyPrefix??'') && (input.status??'ACTIVE')==='ACTIVE')}
      case 'ecs:update-service':state.desired[input.service]=input.desiredCount;return {}
      case 'application-autoscaling:describe-scalable-targets':return {ScalableTargets:input.ResourceIds.map(id=>state.scales[id]).filter(Boolean)}
      case 'application-autoscaling:register-scalable-target':state.scales[input.ResourceId]=input;return {}
      case 'scheduler:list-schedules':return {Schedules:[state.schedule,...(state.otherSchedules??[])].filter(Boolean)}
      case 'scheduler:get-schedule':return [state.schedule,...(state.otherSchedules??[])].find(row=>row?.Name===input.Name&&row.GroupName===input.GroupName)
      case 'scheduler:get-schedule-group':return {Name:input.Name,Arn:arn(scope,'scheduler','schedule-group/'+input.Name),State:'ACTIVE'}
      case 'scheduler:update-schedule':state.schedule={...input,Arn:state.schedule.Arn};return {}
      case 'scheduler:list-tags-for-resource':
        if(!new RegExp(`^arn:aws:scheduler:${scope.region}:${scope.account}:schedule-group/[\\w.-]+$`).test(input.ResourceArn))throw error('ValidationException')
        return {Tags:state.scheduleTags}
      case 'events:list-tags-for-resource':return {Tags:state.scheduleTags}
      case 'events:list-event-buses':return {EventBuses:[{Name:'default'}]}
      case 'events:list-rules':return {Rules:state.eventRule?[state.eventRule]:[]}
      case 'events:describe-rule':return state.eventRule
      case 'events:list-targets-by-rule':return {Targets:state.eventTargets}
      case 'events:disable-rule':case 'events:enable-rule':state.eventRule.State=action==='disable-rule'?'DISABLED':'ENABLED';return {}
      case 'ec2:describe-vpcs':return {Vpcs:input.VpcIds.map(VpcId=>({VpcId,State:'available',OwnerId:scope.account,CidrBlock:network.vpcCidr}))}
      case 'ec2:describe-vpc-attribute':return {VpcId:network.vpcId,[input.Attribute==='enableDnsSupport'?'EnableDnsSupport':'EnableDnsHostnames']:{Value:true}}
      case 'ec2:describe-internet-gateways':return {InternetGateways:[{InternetGatewayId:network.internetGatewayId,OwnerId:scope.account,
        Attachments:[{VpcId:network.vpcId,State:'available'}]}]}
      case 'ec2:describe-availability-zones':return {AvailabilityZones:zones.map(ZoneName=>({ZoneName,RegionName:scope.region,State:'available',ZoneType:'availability-zone'}))}
      case 'ec2:describe-subnets':return {Subnets:subnetRows.filter(row=>!input.SubnetIds || input.SubnetIds.includes(row.SubnetId))}
      case 'ec2:describe-route-tables':return {RouteTables:['Application','Rds'].map(g=>({RouteTableId:resource(state,p,'FirstOpenShared'+g+'RouteTable'),
        VpcId:network.vpcId,Routes:g==='Application'?[{GatewayId:network.internetGatewayId,DestinationCidrBlock:'0.0.0.0/0',State:'active'}]:[{GatewayId:'local'}],
        Associations:subnetRows.filter(row=>row.MapPublicIpOnLaunch===(g==='Application')).map(({SubnetId})=>({SubnetId,Main:false,
          RouteTableAssociationId:'rtbassoc-'+SubnetId.split('-')[1],AssociationState:{State:'associated'}}))}))
        .filter(row=>!input.RouteTableIds||input.RouteTableIds.includes(row.RouteTableId))}
      case 'ec2:describe-vpc-endpoints':return {VpcEndpoints:['s3','dynamodb'].flatMap((name,i)=>{
        const key=i?'FirstOpenSharedDynamoDbGateway':'FirstOpenSharedS3Gateway',declared=p.template.Resources[key]
        if(!declared)return []
        const VpcEndpointId=resource(state,p,key)
        return input.VpcEndpointIds&&!input.VpcEndpointIds.includes(VpcEndpointId)?[]:[{VpcEndpointId,VpcId:network.vpcId,VpcEndpointType:'Gateway',
          State:'available',ServiceName:`com.amazonaws.${scope.region}.${name}`,PolicyDocument:declared.Properties.PolicyDocument,RouteTableIds:['rtb-11111111']}]
      })}
      case 'ec2:describe-security-groups':return {SecurityGroups:(input.GroupIds??Object.values(state.ids)).map(GroupId=>({GroupId,VpcId:state.target.network.vpcId,OwnerId:scope.account}))}
      case 'ec2:describe-network-acls':return {NetworkAcls:[]}
      case 'ec2:describe-vpn-gateways':return {VpnGateways:[]}
      case 'ec2:describe-egress-only-internet-gateways':return {EgressOnlyInternetGateways:[]}
      case 'ec2:describe-nat-gateways':return {NatGateways:[]}
      case 'ec2:describe-transit-gateway-vpc-attachments':return {TransitGatewayVpcAttachments:[]}
      case 'ec2:describe-vpc-peering-connections':return {VpcPeeringConnections:[]}
      case 'ecr:describe-images':return {imageDetails:state.imageMissing?[]:input.imageIds.map(({imageDigest})=>({imageDigest,
        registryId:input.registryId,repositoryName:input.repositoryName}))}
      case 'secretsmanager:describe-secret':return {ARN:input.SecretId,VersionIdsToStages:state.secretVersionMissing?{}:{[uuid(3)]:['AWSCURRENT']}}
      case 'secretsmanager:list-secret-version-ids':return {Versions:state.secretVersionMissing?[]:[{VersionId:uuid(3)}]}
      case 'iam:get-role':return {Role:{Arn:`arn:aws:iam::${scope.account}:role/${input.RoleName}`,RoleId:'AROA'+'A'.repeat(17)}}
      case 'iam:simulate-principal-policy':return {EvaluationResults:input.ActionNames.map(EvalActionName=>({EvalActionName,EvalResourceName:input.ResourceArns[0],EvalDecision:'allowed'}))}
      case 'kms:describe-key':return {KeyMetadata:{Arn:state.db.KmsKeyId,KeyId:state.db.KmsKeyId.split('/').at(-1),AWSAccountId:scope.account,Enabled:true,KeyState:'Enabled',
        KeyUsage:'ENCRYPT_DECRYPT',KeySpec:'SYMMETRIC_DEFAULT',KeyManager:'CUSTOMER'}}
      case 'ecr:describe-repositories':return {repositories:[{registryId:scope.account,repositoryName:state.target.repository,
        repositoryArn:arn(scope,'ecr','repository/'+state.target.repository)}]}
      case 'ecr:batch-get-image':return {images:[{registryId:scope.account,repositoryName:state.target.repository,imageId:input.imageIds[0]}]}
      case 'acm:describe-certificate':return {Certificate:{CertificateArn:input.CertificateArn,Status:'ISSUED',NotAfter:'2028-01-01T00:00:00Z',
        SubjectAlternativeNames:[state.target.edge.domain,'*.'+state.target.edge.tenantDomain]}}
      case 'ec2:describe-security-group-rules':return {SecurityGroupRules:(state.compat?Object.entries(p.template.Resources)
        .filter(([,row])=>/^AWS::EC2::SecurityGroup(?:Ingress|Egress)$/.test(row.Type)).map(([id,row])=>{
          const props=value(state,p,row.Properties),IsEgress=row.Type.endsWith('Egress')
          return {SecurityGroupRuleId:resource(state,p,id),GroupId:props.GroupId,IsEgress,IpProtocol:props.IpProtocol,
            FromPort:props.FromPort,ToPort:props.ToPort,ReferencedGroupInfo:{GroupId:IsEgress?props.DestinationSecurityGroupId:props.SourceSecurityGroupId}}
        }):[state.ids.webSecurity,state.ids.tenantSecurity].map((GroupId,i)=>({
        SecurityGroupRuleId:'sgr-'+String(1+i).repeat(17),GroupId:state.ids.dbSecurity,IsEgress:false,IpProtocol:'tcp',FromPort:5432,ToPort:5432,
        ReferencedGroupInfo:{GroupId},
      }))).filter(row=>input.SecurityGroupRuleIds?.includes(row.SecurityGroupRuleId)||input.Filters?.[0]?.Values.includes(row.GroupId))}
      case 'ec2:describe-network-interfaces':return {NetworkInterfaces:input.Filters?.some(row=>row.Name==='group-id') ? state.foreignEnis ?? []:[]}
      case 'elbv2:describe-load-balancers':
        if(input.Names && state.foreignAlb)return {LoadBalancers:[{LoadBalancerArn:state.foreignAlb}]}
        if(state.albMissing || !p.template.Resources[edgeIds.alb] || input.LoadBalancerArns && input.LoadBalancerArns[0]!==resource(state,p,edgeIds.alb))throw error('LoadBalancerNotFound')
        return {LoadBalancers:[{LoadBalancerArn:resource(state,p,edgeIds.alb),VpcId:state.target.network.vpcId,Type:'application',Scheme:'internet-facing',
          IpAddressType:'ipv4',State:{Code:'active'},AvailabilityZones:subnetRows.filter(row=>row.MapPublicIpOnLaunch).map(({SubnetId})=>({SubnetId})),
          SecurityGroups:[state.ids.albSecurity],DNSName:dns(state),CanonicalHostedZoneId:zone(state)}]}
      case 'elbv2:describe-listeners':return {Listeners:[{ListenerArn:resource(state,p,edgeIds.listener),LoadBalancerArn:resource(state,p,edgeIds.alb),Port:443,Protocol:'HTTPS',
        DefaultActions:[{Type:'fixed-response',FixedResponseConfig:{StatusCode:'404',ContentType:'text/plain'}}]}]}
      case 'elbv2:describe-rules':return {Rules:[{IsDefault:true},...state.objects.flatMap(stack=>Object.entries(stack.template.Resources)
        .filter(([,r])=>r.Type.endsWith('::ListenerRule')).map(([key,r])=>({RuleArn:resource(state,stack,key),Priority:String(r.Properties.Priority),
          Conditions:r.Properties.Conditions?value(state,stack,r.Properties.Conditions):[{Field:'host-header',HostHeaderConfig:{Values:[r.Properties.Host]}}],
          Actions:value(state,stack,r.Properties.Actions)})))].filter(row=>!input.RuleArns||input.RuleArns.includes(row.RuleArn))}
      case 'elbv2:describe-target-groups':{
        const routed=new Set(answer('elbv2','describe-rules',{}).Rules.flatMap(row=>(row.Actions??[]).map(r=>r.TargetGroupArn).filter(Boolean)))
        return {TargetGroups:[...routed].map(TargetGroupArn=>({TargetGroupArn,VpcId:state.target.network.vpcId,TargetType:'ip'}))}
      }
      case 'elbv2:describe-target-health':return {TargetHealthDescriptions:serviceRows(state).filter(row=>row.loadBalancers[0].targetGroupArn===input.TargetGroupArn)
        .flatMap(row=>Array.from({length:row.runningCount},(_,i)=>({Target:{Id:state.wrongHealthIp??taskIp(state,row,i)},TargetHealth:{State:'healthy'}})))}
      case 'route53:list-hosted-zones':return {HostedZones:[{Id:state.target.edge.hostedZoneId}],IsTruncated:false}
      case 'route53:get-hosted-zone':return {HostedZone:{Id:'/hostedzone/'+edge.hostedZoneId,Name:edge.zoneName+'.',Config:{PrivateZone:false}}}
      case 'route53:list-hosted-zones-by-vpc':return {HostedZoneSummaries:[]}
      case 'cloudfront:list-distributions':return {DistributionList:{Items:[],IsTruncated:false}}
      case 'cloudfront:get-distribution':return {ETag:'E-FIXTURE',Distribution:{Id:input.Id,ARN:`arn:aws:cloudfront::${scope.account}:distribution/${input.Id}`,
        Status:'Deployed',DomainName:'dfixture.cloudfront.net',DistributionConfig:{Origins:{Items:[{DomainName:`${state.names.mediaBucket}.s3.${scope.region}.amazonaws.com`,
          OriginAccessControlId:resource(state,p,'FirstOpenSharedTenantMediaOrigin')}]},DefaultCacheBehavior:{FunctionAssociations:{Items:[{
          EventType:'viewer-request',FunctionARN:`arn:aws:cloudfront::${scope.account}:function/${state.names.mediaViewer}`}]}}}}}
      case 'cloudfront:get-origin-access-control':return {OriginAccessControl:{Id:input.Id,OriginAccessControlConfig:{}},ETag:'E-FIXTURE'}
      case 'cloudfront:describe-function':return {FunctionSummary:{Name:input.Name,FunctionMetadata:{FunctionARN:`arn:aws:cloudfront::${scope.account}:function/${input.Name}`,
        CreatedTime:'2026-12-01T10:00:00Z'}},ETag:'E-FIXTURE'}
      case 's3api:get-bucket-location':return {LocationConstraint:scope.region}
      case 's3api:get-public-access-block':return {PublicAccessBlockConfiguration:{BlockPublicAcls:true,IgnorePublicAcls:true,BlockPublicPolicy:true,RestrictPublicBuckets:true}}
      case 's3api:head-bucket':return {}
      case 's3api:list-buckets':return {Buckets:[{Name:state.names.mediaBucket,BucketRegion:scope.region}]}
      case 's3api:get-object-lock-configuration':return {ObjectLockConfiguration:{ObjectLockEnabled:'Disabled'}}
      case 's3api:get-bucket-tagging':return {TagSet:[]}
      case 's3api:get-bucket-versioning':return {Status:'Enabled'}
      case 's3api:get-bucket-policy':throw error('NoSuchBucketPolicy')
      case 's3api:list-object-versions':return {Versions:[],DeleteMarkers:[],IsTruncated:false}
      case 's3api:list-objects-v2':return {Contents:[],IsTruncated:false}
      case 's3api:list-multipart-uploads':return {Uploads:[],IsTruncated:false}
      case 'route53:list-resource-record-sets':return {ResourceRecordSets:state.objects.flatMap(stack=>Object.values(stack.template.Resources)
        .filter(row=>row.Type==='AWS::Route53::RecordSet').map(row=>value(state,stack,row.Properties))).concat(state.externalAliases??[]),IsTruncated:false}
      case 'cloudtrail:lookup-events':return {Events:state.trail}
      case 'route53:change-resource-record-sets': {
        const [item]=input.ChangeBatch.Changes,{Action,ResourceRecordSet:record}=item
        const index=state.externalAliases.findIndex(row=>row.Name===record.Name&&row.Type===record.Type)
        if(Action==='DELETE'){assert.deepEqual(state.externalAliases[index],record);state.externalAliases.splice(index,1)}
        else {assert.equal(Action,'CREATE');assert.equal(index,-1);state.externalAliases.push(record)}
        state.trail.push(routeAudit(scope,input.HostedZoneId,input.ChangeBatch.Comment,Action,record,state.clock+state.calls.length))
        return {ChangeInfo:{Id:'/change/FIXTURE123',Status:'INSYNC'}}
      }
      case 'route53:get-change':return {ChangeInfo:{Id:input.Id,Status:'INSYNC'}}
      default:assert.fail('Unapproved AWS operation '+op)
    }
  }
  // Calls mutate one model synchronously. Save through a queue because inventory reads run in parallel.
  let saving=Promise.resolve()
  const save=()=>saving=saving.then(persist)
  return {now:()=>state.clock,sleep:async ms=>{state.clock+=ms},health:async url=>{state.calls.push(['https:health',url]);await save();return 200},
    request:async (service,action,input={})=>{
      const op=service+':'+action
      state.calls.push([op, input])
      const simulate=state.inject?.op===op && (!state.inject.target || Object.values(input).includes(state.inject.target)) &&
        (state.inject.skip===undefined || state.inject.skip--===0)
      try {
        if(simulate && state.inject.before) { const code=state.inject.code??'AccessDenied';state.inject=null;throw error(code) }
        const result=structuredClone(answer(service,action,input))
        if(simulate && state.inject.exit) {state.inject=null;await save();process.exit(77)}
        if(simulate){state.inject=null;throw error('RequestTimeout')}
        return result
      } finally {await save()}
    }}
}

export async function createOfflineTransport({config,operation}) {
  assert.ok(['deploy','delete'].includes(operation))
  const {request,...rest}=await createFoundationPowerOffline({directory:process.env.TECHLONG_POWER_COMPAT_TEST_MATERIALS})
  return {...rest,request,fetch:async()=>assert.fail('Unexpected deploy preview HTTP'),
    readDatabase:async()=>assert.fail('Unexpected deletion preview database connection')}
}
