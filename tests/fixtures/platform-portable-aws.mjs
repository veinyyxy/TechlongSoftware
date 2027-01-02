import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { hash, references } from '../../ops/temporary-idle/environment-cfn.mjs'
import { checkIngress, ingressPolicy } from '../../ops/platform-hosting-v1/ingress.mjs'
import { readPermanentTarget, sides } from '../../ops/platform-hosting-deploy-v1/permanent-target.mjs'
import { FIRST_OPEN_BASELINE_OBJECTS } from '../../lib/deployments/execution/first-onboarding-baseline-versions.ts'
import { firstOpenMediaBoundaryPolicy } from '../../lib/deployments/execution/first-open-shared-media-access.ts'
import { firstOpenTenantExecutionBoundaryPolicy } from '../../ops/platform-hosting-v1/first-open-tenant-media.ts'
import { portableWebInjectedSecrets } from './platform-portable-web-secrets.mjs'
import { portableTenantDigest, portableTenantManifest } from './platform-portable-tenant-release.mjs'
import { pg16ReleaseConstraints } from './pg16-release-directory.mjs'
import { migrationChecksum } from '../../scripts/migration-checksum.mjs'
import { regionalCa } from './platform-foundation-prepare-aws.mjs'
import { privateInitProvider } from './platform-control-init-provider.mjs'
import { connectImportDatabase } from './platform-control-import-db.mjs'
import { applyControlHistorySql, controlHistoryReadback } from './platform-control-history-sql.mjs'
import { applyWebGrants, effectivePrivilege, entitlementScopeValid, readWebGuard } from './control-web-acl.mjs'

export const cookie = 'saas_session=' + '5'.repeat(64)
export const at = '2026-01-01T12:00:00.000Z'
export const gatewayPolicy = { Version: '2012-10-17', Statement: [] }
const providerError = (providerCode, providerDetail) => Object.assign(new Error(providerCode), { providerCode, providerDetail })
const exactMissing = id => providerError('ValidationError', `Stack with id ${id} does not exist`)

export function createFoundationControlOfflineTransport({ config, scope }) {
  return createOfflineTransport({ config, scope, operation: 'foundation-control' })
}

export function createFoundationInitOfflineTransport({ config, scope }) {
  return createOfflineTransport({ config, scope, operation: 'foundation-init' })
}

export async function createFoundationImportOfflineTransport({ config, scope }) {
  const transport = await createOfflineTransport({ config,scope,operation:'foundation-import' })
  const state = JSON.parse(await readFile(process.env.TECHLONG_PORTABILITY_TEST_STATE,'utf8'))
  const useCli = state.environments[scope.stackName].privateInit?.importCliFixture
  const runCli = async (file,args,options) => {
    assert.equal(file,'aws')
    assert.equal(options.env.AWS_CLI_OUTPUT_ENCODING,'UTF-8')
    assert.equal(options.env.AWS_CLI_FILE_ENCODING,'UTF-8')
    assert.equal(options.encoding,'buffer')
    assert.equal(options.env.TECHLONG_CONTROL_IMPORT_SOURCE_URL,undefined)
    const value = args[args.indexOf('--cli-input-json')+1]
    const input = JSON.parse(value.startsWith('file://') ? await readFile(value.slice(7),'utf8') : value)
    if (args[0] === 'dynamodb' && args[1] === 'delete-item' && input.ConditionExpression === 'payload = :value') {
      const journal = JSON.parse(await readFile(join(process.argv[2],'control-data-import.run.json'),'utf8'))
      const key = input.Key.operationKey.S
      const phase = Object.values(journal.phases).find(row=>row.state.package?.parts.includes(key) ||
        Object.values(row.state.package?.out ?? {}).includes(key))
      assert.ok(phase?.state.captured, 'transfer record must be persisted before delete')
    }
    try {
      const result = await transport.request(args[0],args[1],input,args[args.indexOf('--region')+1])
      if (args[0] === 'dynamodb' && args[1] === 'get-item') {
        if (args.includes('--query')) {
          assert.equal(args[args.indexOf('--query')+1],'{Item:Item}')
          return { stdout:Buffer.from(JSON.stringify({ Item:result.Item ?? null }),'utf8') }
        }
        if (!result.Item) return { stdout:Buffer.alloc(0) }
      }
      return { stdout:Buffer.from(JSON.stringify(result),'utf8'), stderr:Buffer.alloc(0) }
    } catch (error) {
      if (error.message === 'OFFLINE_EMPTY_GET_ITEM_STDOUT') return { stdout:Buffer.alloc(0) }
      const stderr = error.message === 'OFFLINE_CP1252' ? "'charmap' codec can't encode characters" :
        error.message === 'OFFLINE_READ_TIMEOUT' ? 'Read timeout on endpoint URL' :
        error.providerCode ? JSON.stringify({ Code:error.providerCode, Message:'fixture-private text' }) : 'offline child failure'
      throw Object.assign(Error('offline AWS CLI'),{ code:255, stderr:Buffer.from(stderr) })
    }
  }
  return { ...transport, resolve4:async host=>{assert.equal(host,'synthetic.neon.tech'); return ['8.8.4.4']},
    ...(useCli && {runCli}),
    createImportSecret: input=>transport.request('secretsmanager','create-secret',input) }
}

export async function createOfflineTransport({ config, scope, operation, acceptanceRecovery, stateFile = process.env.TECHLONG_PORTABILITY_TEST_STATE }) {
  const target = readPermanentTarget(config.target ?? config.materials?.target)
  const filename = stateFile
  const all = JSON.parse(await readFile(filename, 'utf8'))
  const current = all.environments[scope.stackName]
  const now = () => current.clock ?? Date.parse('2026-12-08T12:00:00.000Z')
  const acceptanceToken = (current.renewalToken ? '6' : '5').repeat(64)
  const sessionCookie = current.useRenewedCookie ? 'saas_session=' + '6'.repeat(64) : cookie
  const sha256 = value => createHash('sha256').update(value).digest('hex')
  assert.ok(current, scope.stackName)
  const { account, region } = scope
  const { edge, names, rds, roles, network, repository, firstOpen } = target
  const opening = firstOpen?.installation
  const { host, dbi, physical, stackIds } = current
  const readArn = (service, value) => `arn:aws:${service}:${region}:${account}:${value}`
  const alb = readArn('elasticloadbalancing', `loadbalancer/app/${names.alb}/1111111111111111`)
  const listener = port => alb.replace(':loadbalancer/', ':listener/') + '/' + String(port).padStart(16, '0')
  const ruleArn = listener(443).replace(':listener/', ':listener-rule/') + '/0000000000000001'
  const albDns = `${names.alb}-100.${region}.elb.amazonaws.com`
  const zone = { Id: '/hostedzone/' + edge.hostedZoneId, Name: edge.zoneName + '.', Config: { PrivateZone: false }, CallerReference: 'zone-fixture' }
  const prepared = current.preparedFoundation
  const preparedNetwork = current.foundationNetwork
  const preparedTags = owner => [{ Key: 'techlong:foundation-owner', Value: owner }]
  const preparedZone = prepared ? { ...zone, CallerReference: 'techlong-foundation-' + prepared.owner } : zone
  const tg = readArn('elasticloadbalancing', `targetgroup/${names.alb}/1111111111111111`)
  const cluster = name => readArn('ecs', `cluster/${name}`)
  const svc = readArn('ecs', `service/${names.cluster}/${names.service}`)
  const task = readArn('ecs', `task/${names.cluster}/${'1'.repeat(32)}`)
  const activeTask = () => current.activeWebTask ?? task
  const taskIp = '10.12.10.42'
  const dbArn = readArn('rds', 'db:' + rds.identifier)
  const outputPairs = {
    ClusterName: cluster(names.cluster), FirstOpenPostgresResourceId: dbi, FirstOpenPostgresHost: host,
    FirstOpenPostgresPort: '5432', FirstOpenPostgresInstanceIdentifier: rds.identifier, FirstOpenPostgresControlDatabase: 'techlong_control',
    FirstOpenSharedVpcId: network.vpcId, VpcId: network.vpcId, FirstOpenSharedAlbArn: alb, FirstOpenSharedAlbDnsName: albDns,
    FirstOpenSharedAlbCanonicalHostedZoneId: 'ZALBFIXTURE', FirstOpenSharedAlbSecurityGroupId: physical.FirstOpenSharedAlbSecurityGroup,
    FirstOpenSharedTenantSecurityGroupId: physical.FirstOpenSharedTenantSecurityGroup,
    FirstOpenPlatformWebSecurityGroupId: physical.FirstOpenPlatformWebSecurityGroup,
    PlatformWebSecurityGroupId: physical.FirstOpenPlatformWebSecurityGroup,
    FirstOpenSharedControlPort: '9443', ControlPort: '9443',
    FirstOpenSharedHttpsListenerArn: listener(443), HttpsListenerArn: listener(443),
    FirstOpenSharedControlListenerArn: listener(8443), ControlListenerArn: listener(8443), FirstOpenSharedWebTargetGroupArn: tg,
    FirstOpenSharedTenantFilesBucket: names.mediaBucket, FirstOpenSharedTenantMediaUrl: `https://d${dbi.toLowerCase().slice(3)}.cloudfront.net`,
    FirstOpenSharedS3GatewayId: physical.FirstOpenSharedS3Gateway, FirstOpenSharedDynamoDbGatewayId: physical.FirstOpenSharedDynamoDbGateway,
    TenantDomainSuffix: edge.tenantDomain, Url: `https://${edge.domain}`, TaskSecurityGroupId: physical.FirstOpenSharedTenantSecurityGroup,
    FirstOpenTenantPublicSubnetIds: [physical.FirstOpenSharedApplicationSubnetA, physical.FirstOpenSharedApplicationSubnetB].join(','),
    SubnetIds: [physical.FirstOpenSharedApplicationSubnetA, physical.FirstOpenSharedApplicationSubnetB].join(','),
  }
  const fixedResponse = [{ Type: 'fixed-response', FixedResponseConfig: { StatusCode: '404', ContentType: 'text/plain' } }]
  const alias = { Name: edge.domain + '.', Type: 'A', AliasTarget: { DNSName: albDns + '.', HostedZoneId: 'ZALBFIXTURE', EvaluateTargetHealth: true } }
  const appTable = network.applicationRouteTableId ?? physical.FirstOpenSharedApplicationRouteTable
  const dbTable = physical.FirstOpenSharedRdsRouteTable
  const bindings = id => ({ Cluster: cluster(names.cluster), CellCluster: cluster(names.cellCluster), Service: svc,
    TaskDefinition: `${readArn('ecs', `task-definition/${names.taskFamily}`)}:${current.revision ?? 1}`, FirstOpenSharedAlb: alb,
    FirstOpenSharedHttpsListener: listener(443), FirstOpenSharedControlListener: listener(8443), FirstOpenSharedWebTargetGroup: tg,
    FirstOpenSharedWebListenerRule: ruleArn, FirstOpenPostgresDatabase: rds.identifier, FirstOpenSharedTenantFiles: names.mediaBucket,
    FirstOpenSharedTenantMediaViewer: names.mediaViewer, FirstOpenSharedWebDns: alias.Name,
  })[id] ?? physical[id] ?? 'cfn-' + id
  const platform = () => current.stacks.platform?.status === 'REVIEW_IN_PROGRESS' ? {} : current.stacks.platform?.template.Resources ?? {}
  const web = () => platform().TaskDefinition?.Properties?.ContainerDefinitions[0]
  const live = id => Object.hasOwn(platform(), id)
  const subnetData = () => ['Application', 'Rds'].flatMap(group => network.zones.flatMap((zone, i) => {
    const id = `FirstOpenShared${group}Subnet${i === 0 ? 'A' : 'B'}`
    return live(id) ? [{ SubnetId: bindings(id), VpcId: network.vpcId, AvailabilityZone: zone, OwnerId: account,
      CidrBlock: (group === 'Rds' ? network.databaseSubnets : network.publicSubnets).find(x => x.availabilityZone === zone).cidrBlock,
      MapPublicIpOnLaunch: group !== 'Rds' }] : []
  }))
  const routeData = () => [
    { id: appTable, assoc: 'Application', exists: Boolean(network.applicationRouteTableId || live('FirstOpenSharedApplicationRouteTable')) },
    { id: dbTable, assoc: 'Rds', exists: live('FirstOpenSharedRdsRouteTable') },
  ].filter(row => row.exists).map(({ id, assoc }) => ({ RouteTableId: id, VpcId: network.vpcId, OwnerId: account,
    Routes: [{ State: 'active', DestinationCidrBlock: network.vpcCidr, GatewayId: 'local' }, ...(assoc === 'Application' ?
      [{ State: 'active', DestinationCidrBlock: '0.0.0.0/0', GatewayId: network.internetGatewayId }] : [])],
    Associations: [...['A', 'B'].filter(letter => live(`FirstOpenShared${assoc}Subnet${letter}`)).map(letter =>
      ({ RouteTableAssociationId: bindings(`FirstOpenShared${assoc}SubnetRoute${letter}`), Main: false,
        SubnetId: bindings(`FirstOpenShared${assoc}Subnet${letter}`), AssociationState: { State: 'associated' } })),
    ...(id === all.shared.routeTable ? [all.shared.association] : [])],
  }))
  const gateways = () => [['s3', 'FirstOpenSharedS3Gateway'], ['dynamodb', 'FirstOpenSharedDynamoDbGateway']].flatMap(([service, id]) => {
    const external = network.gatewayEndpoints?.[service]
    if (!external && !live(id)) return []
    return [{ VpcEndpointId: external?.id ?? bindings(id), VpcId: network.vpcId, VpcEndpointType: 'Gateway',
      ServiceName: `com.amazonaws.${region}.${service}`, State: 'available', OwnerId: account,
      RouteTableIds: current.fault === 'unassociated' ? [] : [appTable, ...(current.extraGatewayRoutes?.[service] ?? [])],
      PolicyDocument: JSON.stringify(external ? gatewayPolicy : platform()[id].Properties.PolicyDocument) }]
  })
  const nativeKmsArn = readArn('kms', 'key/00000000-0000-4000-8000-000000000032')
  const effectiveKmsArn = rds.kmsKeyArn ?? nativeKmsArn
  const db = () => ({ DBInstanceIdentifier: rds.identifier, DBInstanceArn: dbArn, DbiResourceId: current.fault === 'wrong-rds-id' ? 'db-FOREIGN' : dbi, DBInstanceStatus: 'available',
    Engine: 'postgres', EngineVersion: '16.14', Port: 5432, DBName: 'techlong_control', PubliclyAccessible: false,
    DeletionProtection: current.protected !== false, StorageEncrypted: true, KmsKeyId: effectiveKmsArn,
    Endpoint: { Address: host, Port: 5432 }, DBSubnetGroup: { VpcId: current.fault === 'wrong-rds-vpc' ? 'vpc-99999999' : network.vpcId,
      DBSubnetGroupName: physical.FirstOpenPostgresSubnetGroup },
    VpcSecurityGroups: [{ VpcSecurityGroupId: physical.FirstOpenPostgresSecurityGroup, Status: 'active' }],
    ...(current.controlFoundation && { MasterUsername: 'techlongadmin', MasterUserSecret: { SecretArn: current.controlFoundation.master.ARN, SecretStatus: 'active' } }) })
  const repo = { registryId: account, repositoryName: repository, repositoryArn: readArn('ecr', 'repository/' + repository), createdAt: at }
  const secrets = [rds.ca.pin, ...(firstOpen ? [firstOpen.controlPublicKey] : []), ...Object.values(firstOpen?.stripe ?? {}),
    ...(opening ? [opening.control.credentials, opening.bootstrapLogin, opening.bootstrapSeed,
      ...(opening.tenantPayment.mode === 'test' ? [opening.tenantPayment.pin] : [])] : []),
    ...Object.values(config.target.control?.logins ?? {})]
  const serviceRow = () => ({ serviceArn: svc, serviceName: names.service, clusterArn: cluster(names.cluster), status: 'ACTIVE',
    launchType: 'FARGATE', enableExecuteCommand: false, desiredCount: current.scaled ?? 1, runningCount: current.scaled ?? 1,
    pendingCount: 0, platformVersion: '1.4.0', taskDefinition: bindings('TaskDefinition'), deployments: [{ rolloutState: 'COMPLETED' }],
    loadBalancers: [{ targetGroupArn: tg, containerName: 'web', containerPort: 3000 }],
    deploymentConfiguration: {
      minimumHealthyPercent: platform().Service?.Properties.DeploymentConfiguration.MinimumHealthyPercent,
      maximumPercent: platform().Service?.Properties.DeploymentConfiguration.MaximumPercent,
      deploymentCircuitBreaker: { enable: true, rollback: true }, ...current.rolloutConfiguration,
    },
    networkConfiguration: { awsvpcConfiguration: { assignPublicIp: 'ENABLED',
      subnets: subnetData().filter(row => row.MapPublicIpOnLaunch).map(row => row.SubnetId),
      securityGroups: [physical.FirstOpenPlatformWebSecurityGroup] } } })
  const rolloutNewTask = () => readArn('ecs', `task/${names.cluster}/${String((current.revision ?? 1) + 1).padStart(32, '0')}`)
  const rolloutIp = () => current.activeWebIp === '172.31.127.20' ? '172.31.127.21' : '172.31.127.20'
  const webTargets = () => {
    const pending = current.webRollout
    if (!pending) return [{ ip: current.activeWebIp ?? taskIp, state: current.webTargetUnhealthy ? 'unhealthy' : 'healthy' }]
    return [{ ip: current.activeWebIp ?? taskIp, state: pending.phase < 4 ? 'healthy' : 'draining' },
      { ip: rolloutIp(), state: pending.phase >= 3 || current.observeWebRollout === 'other-revision' && pending.phase === 2 ? 'healthy' :
        current.observeWebRollout === 'alb-health' && pending.phase === 2 ? 'unhealthy' : 'initial' }]
  }
  const webTasks = () => {
    const pending = current.webRollout
    const describe = (taskArn, definition, image, privateIPv4Address, state) => ({
      taskArn, lastStatus: state, healthStatus: state === 'RUNNING' ? current.webTaskHealth ?? 'HEALTHY' : 'UNKNOWN',
      clusterArn: cluster(names.cluster), group: 'service:' + names.service, taskDefinitionArn: definition,
      containers: [{ lastStatus: state, imageDigest: image.split('@')[1] }],
      attachments: [{ details: [{ name: 'privateIPv4Address', value: privateIPv4Address }] }],
    })
    const previous = describe(activeTask(), bindings('TaskDefinition'), web().Image, current.activeWebIp ?? taskIp,
      current.scaled === 0 ? 'STOPPED' : 'RUNNING')
    if (!pending) return [previous]
    const next = describe(rolloutNewTask(), bindings('TaskDefinition').replace(/:\d+$/, ':' + ((current.revision ?? 1) + 1)),
      pending.next.template.Resources.TaskDefinition.Properties.ContainerDefinitions[0].Image, rolloutIp(),
      pending.phase === 1 ? 'PENDING' :
        ['startup', 'secret-read'].includes(current.observeWebRollout) ? 'STOPPED' : 'RUNNING')
    if (pending.phase < 3) next.healthStatus = pending.phase !== 2 ? 'UNKNOWN' :
      current.webRolloutReadiness ? current.webRolloutReadiness.status === 200 && current.webRolloutReadiness.readiness === 'v1' ? 'HEALTHY' : 'UNHEALTHY' :
        current.observeWebRollout === 'alb-health' ? 'HEALTHY' : 'UNKNOWN'
    if (pending.phase === 2 && current.webRolloutFaultCode) {
      pending.observedFault = current.webRolloutFaultCode
      if (next.lastStatus === 'STOPPED') next.stoppedReason = pending.observedFault
    }
    if (pending.phase === 2 && current.observeWebRollout === 'other-revision') {
      next.taskDefinitionArn = next.taskDefinitionArn.replace(/:\d+$/, ':901')
      next.healthStatus = 'HEALTHY'
      return [next]
    }
    return [previous, next]
  }
  const changeResponse = (side, input, before, template) => {
    const from = before?.template.Resources ?? {}, to = template.Resources
    const changed = new Set(Object.keys(to).filter(id => hash(to[id]) !== hash(from[id] ?? null)))
    const removing = Object.keys(from).filter(id => !to[id])
    if (!removing.length) for (const [id, resource] of Object.entries(to)) {
      if (references(resource).some(ref => changed.has(ref))) changed.add(id)
    }
    const rows = [...changed, ...removing].map(id => ({ Type: 'Resource', ResourceChange: {
      LogicalResourceId: id, ResourceType: (to[id] ?? from[id]).Type,
      Action: !to[id] ? 'Remove' : from[id] ? 'Modify' : 'Add',
      ...(from[id] && { PhysicalResourceId: bindings(id), Replacement: 'False' }),
      ...(!to[id] && { PolicyAction: from[id].DeletionPolicy === 'Retain' ? 'Retain' : 'Delete' }),
      ...(removing.length && to[id] && { Scope: ['DeletionPolicy'], Details: [{ Target: { Attribute: 'DeletionPolicy' } }] }),
    } }))
    return { ChangeSetId: readArn('cloudformation', 'changeSet/' + input.ChangeSetName + '/fixture'), StackId: stackIds[side],
      Status: 'CREATE_COMPLETE', ExecutionStatus: 'AVAILABLE', Tags: input.Tags, Capabilities: input.Capabilities, Changes: rows }
  }

  function cfn(action, input) {
    const dynamicStacks = current.dynamicTenantStacks ?? []
    if (action === 'list-stacks') {
      return { StackSummaries: dynamicStacks.map(({ StackId, StackName, StackStatus }) => ({ StackId, StackName, StackStatus })) }
    }
    if (action === 'describe-stacks') {
      const tenant = dynamicStacks.find(({ StackId }) => StackId === input.StackName)
      if (tenant) return { Stacks: [tenant] }
    }
    if (action === 'list-imports') {
      const cell = current.stacks.cell
      return { Imports: [...(cell && Object.values(cell.template.Outputs).some(row => row.Value?.['Fn::ImportValue'] === input.ExportName) ?
        [names.cell] : []), ...(current.foreignManagementImporter ? [current.foreignManagementImporter] : [])] }
    }
    const side = sides.find(key => names[key] === input.StackName || stackIds[key] === input.StackName)
    assert.ok(side, `unexpected stack ${input.StackName}`)
    const row = current.stacks[side]
    const change = Object.values(current.changes ?? {}).find(entry => entry.response.StackId === stackIds[side] &&
      [entry.response.ChangeSetId, entry.response.ChangeSetId.split('/')[1]].includes(input.ChangeSetName))
    if (action === 'describe-stacks') {
      if (!row) throw exactMissing(input.StackName)
      if (side === 'platform' && current.webRollout) {
        const pending = current.webRollout
        pending.phase++
        const readiness = current.webRolloutReadiness
        const runtimeFault = ['configuration', 'database'].includes(current.observeWebRollout)
        if (pending.phase === 3 && current.observeWebRollout !== true && (!runtimeFault || readiness && readiness.status !== 200)) {
          current.lastWebRolloutFailure = pending.observedFault
          row.status = 'UPDATE_ROLLBACK_COMPLETE'
          row.updated = pending.next.updated
          current.changes[pending.next.changeSetId].response.ExecutionStatus = 'EXECUTE_COMPLETE'
          delete current.webRollout
        } else if (pending.phase === 5) {
          current.activeWebTask = rolloutNewTask()
          current.activeWebIp = rolloutIp()
          current.revision = (current.revision ?? 1) + 1
          Object.assign(row, pending.next)
          current.changes[pending.next.changeSetId].response.ExecutionStatus = 'EXECUTE_COMPLETE'
          delete current.webRollout
        }
      }
      return { Stacks: [{ StackName: names[side], StackId: current.fault === 'wrong-stack' && side === 'platform' ?
        stackIds[side].replace(/[^/]+$/, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') : stackIds[side], StackStatus: row.status,
      RoleARN: row.role, ...(row.changeSetId && { ChangeSetId: row.changeSetId }), Tags: row.tags,
      CreationTime: at, LastUpdatedTime: row.updated ?? at, Parameters: [],
      Outputs: Object.entries(row.template.Outputs).map(([OutputKey, value]) => ({ OutputKey,
        OutputValue: OutputKey === current.installEvidenceFaults?.[side]?.wrongOutput ? 'foreign-output' :
          side === 'cell' && OutputKey === 'ClusterName' ? names.cellCluster :
          typeof value.Value === 'string' ? value.Value : outputPairs[OutputKey], ExportName: value.Export?.Name })),
      }] }
    }
    if (action === 'get-template') return { TemplateBody: (change ?? row).template }
    if (action === 'list-stack-resources') {
      const faults = current.installEvidenceFaults?.[side] ?? {}
      const resources = Object.entries(row.template.Resources).filter(([id]) => id !== faults.missingResource).map(([id, resource]) =>
        ({ LogicalResourceId: id, ResourceType: resource.Type, PhysicalResourceId: bindings(id),
          ResourceStatus: id === faults.incompleteResource ? 'CREATE_IN_PROGRESS' : 'CREATE_COMPLETE' }))
      if (faults.extraResource) resources.push({ LogicalResourceId: 'UnexpectedResource', ResourceType: 'AWS::S3::Bucket',
        PhysicalResourceId: 'foreign-bucket', ResourceStatus: 'CREATE_COMPLETE' })
      return { StackResourceSummaries: resources }
    }
    if (action === 'describe-stack-events') return { StackEvents: row.events ?? [] }
    if (action === 'describe-stack-resource') {
      const id = input.LogicalResourceId
      const resource = (row ?? current.deletedStacks?.[side])?.template.Resources[id]
      assert.ok(resource, `${side}/${id}`)
      const candidate = side === 'platform' && id === 'TaskDefinition' && current.webRollout
      const physicalId = candidate ? bindings(id).replace(/:\d+$/, ':' + ((current.revision ?? 1) + 1)) : bindings(id)
      return { StackResourceDetail: { StackId: stackIds[side], LogicalResourceId: id,
        PhysicalResourceId: physicalId, ResourceType: resource.Type, ResourceStatus: row ? 'CREATE_COMPLETE' : 'DELETE_COMPLETE' } }
    }
    if (action === 'list-change-sets') {
      const faults = current.installEvidenceFaults?.[side]
      if (row?.status === 'CREATE_COMPLETE' && faults?.gone || row?.status === 'REVIEW_IN_PROGRESS' && faults?.pendingGone)
        return { Summaries: [] }
      const Summaries = Object.values(current.changes ?? {}).filter(({ response }) => response.StackId === stackIds[side])
        .map(({ response: { ChangeSetId, StackId, Status, ExecutionStatus } }) =>
          ({ ChangeSetId, ChangeSetName: ChangeSetId.split('/')[1], StackId, Status, ExecutionStatus }))
      return { Summaries }
    }
    if (action === 'create-change-set') {
      const template = JSON.parse(input.TemplateBody)
      const response = changeResponse(side, input, row, template)
      current.changes ??= {}
      current.changes[response.ChangeSetId] = { template, response, role: input.RoleARN ?? row?.role, type: input.ChangeSetType }
      if (current.openingArrivesOnChangeSet && input.ChangeSetType === 'UPDATE' && row?.template.Resources.Service && template.Resources.Service) {
        current.openingProtected = true
      }
      if (!row) current.stacks[side] = { template, role: input.RoleARN, tags: input.Tags, status: 'REVIEW_IN_PROGRESS',
        changeSetId: response.ChangeSetId }
      if (side === 'platform' && current.fault === 'install-lost-create-ack') throw providerError('OFFLINE_CHANGE_SET_ACK_LOST')
      return { Id: response.ChangeSetId, StackId: response.StackId }
    }
    if (action === 'describe-change-set') {
      const fault = current.installEvidenceFaults?.[side] ?? {}
      if (row?.status === 'CREATE_COMPLETE') {
        if (fault.changeReadError) throw providerError(fault.changeReadError)
        if (fault.nameMissing && !input.ChangeSetName.startsWith('arn:')) throw providerError('ChangeSetNotFound')
        if (fault.gone) throw providerError('ChangeSetNotFound')
      }
      if (row?.status === 'REVIEW_IN_PROGRESS' && fault.pendingGone) throw providerError('ChangeSetNotFound')
      if (!change) throw providerError('ChangeSetNotFound')
      if (row?.status === 'REVIEW_IN_PROGRESS' && fault.pendingIncomplete) return { ...change.response, Changes: change.response.Changes.slice(1) }
      return change.response
    }
    if (action === 'execute-change-set') {
      const hasWeb = change.template.Resources.TaskDefinition
      if (current.observeWebRollout && hasWeb && web() && change.type === 'UPDATE') {
        row.status = 'UPDATE_IN_PROGRESS'
        current.webRollout = { phase: 0, next: { template: change.template, role: change.role,
          tags: change.response.Tags, status: 'UPDATE_COMPLETE', updated: new Date(Date.parse(at) + all.calls.length * 1000).toISOString(),
          changeSetId: change.response.ChangeSetId } }
        change.response.ExecutionStatus = 'EXECUTE_IN_PROGRESS'
        return {}
      }
      if (hasWeb && current.fault === 'web-rollback') {
        row.status = 'UPDATE_ROLLBACK_COMPLETE'
        row.updated = '2026-01-02T12:00:00.000Z'
      } else {
        if (hasWeb && web() && hash(web()) !== hash(hasWeb.Properties.ContainerDefinitions[0])) current.revision = (current.revision ?? 1) + 1
        current.stacks[side] = { template: change.template, role: change.role, tags: change.response.Tags,
          status: change.type + '_COMPLETE', updated: new Date(Date.parse(at) + all.calls.length * 1000).toISOString(),
          changeSetId: change.response.ChangeSetId, events: change.type === 'CREATE' ? [{
            EventId: names[side] + '-creation', StackId: stackIds[side], StackName: names[side], LogicalResourceId: names[side],
            PhysicalResourceId: stackIds[side], ResourceType: 'AWS::CloudFormation::Stack', ResourceStatus: 'CREATE_COMPLETE',
            ClientRequestToken: input.ClientRequestToken, Timestamp: at,
          }] : row?.events }
        if (change.type === 'CREATE' && side === 'platform') current.dbPresent = true
      }
      change.response.ExecutionStatus = 'EXECUTE_COMPLETE'
      if (change.type === 'CREATE' && (side === 'platform' && current.fault === 'install-lost-execute-ack' ||
          side === 'cell' && current.fault === 'install-lost-cell-execute-ack'))
        throw providerError('OFFLINE_CHANGE_SET_ACK_LOST')
      if (hasWeb && current.fault === 'web-lost-execute-ack') throw providerError('OFFLINE_WEB_EXECUTE_ACK_LOST')
      return {}
    }
    if (action === 'delete-stack') {
      if (side === 'platform' && row.template.Resources.TaskDefinition?.DeletionPolicy === 'Retain') {
        current.retainedTaskDefinition = row.template.Resources.TaskDefinition.Properties
      }
      current.deletedStacks ??= {}
      current.deletedStacks[side] = row
      delete current.stacks[side]
      return {}
    }
    assert.fail(action)
  }

  const privateInit = (acceptanceRecovery || ['foundation-init','foundation-import'].includes(operation)) && privateInitProvider({ current, all, account, region, cluster: cluster(names.cluster),
    vpc: network.vpcId, rdsGroup: physical.FirstOpenPostgresSecurityGroup, repository, now, connectControl,
    connectImport: binding=>connectImportDatabase(binding,current), save: () => save(),
    networkSubnets: () => subnetData().filter(row => row.MapPublicIpOnLaunch).map(row => row.SubnetId) })
  async function respond(service, action, input) {
    if (privateInit && service === 'ecs' && (action === 'describe-task-definition' && input.taskDefinition === bindings('TaskDefinition') ||
        action === 'describe-tasks' && input.tasks.every(arn => arn === activeTask()))) return respondBase(service, action, input)
    if (operation === 'deploy' && service === 'ecs' && current.privateInit &&
        (action === 'list-task-definitions' && input.familyPrefix?.startsWith('techlong-control-init-') ||
        action === 'describe-task-definition' && input.taskDefinition?.includes(':task-definition/techlong-control-init-')) && !acceptanceRecovery) {
      return privateInitProvider({ current, all }).handle(service, action, input, respondBase)
    }
    return (privateInit && await privateInit.handle(service, action, input, respondBase)) || respondBase(service, action, input)
  }
  async function respondBase(service, action, input) {
    if (service === 'cloudformation') return cfn(action, input)
    if (service === 'sts') return { Account: current.fault === 'identity' ? '999999999999' : account,
      Arn: scope.principalArn, UserId: scope.principalId ?? 'AIDAEXAMPLEPLATFORM1' }
    if (service === 'dynamodb') {
      if (action === 'list-tags-of-resource' && current.foundationBase) return { Tags: current.foundationBase.coordinationTags ?? [] }
      if (action === 'describe-table' && firstOpen && input.TableName === firstOpen.ownershipTableArn) {
        return { Table: { TableArn: firstOpen.ownershipTableArn, TableId: 'first-open-authority-table', TableStatus: 'ACTIVE',
          KeySchema: [{ AttributeName: 'authority_key', KeyType: 'HASH' }] } }
      }
      assert.equal(input.TableName, names.coordination)
      if (action === 'describe-table') return { Table: { TableName: names.coordination, TableArn: readArn('dynamodb', 'table/' + names.coordination),
        TableId: target.coordinationTableId, TableStatus: 'ACTIVE', KeySchema: [{ AttributeName: 'operationKey', KeyType: 'HASH' }] } }
      const items = all.locks
      const key = (input.Key ?? input.Item).operationKey.S
      if (action === 'get-item') return { Item: items[key] }
      if (action === 'put-item') {
        const previous = items[key]
        if (previous && (previous.state?.S !== 'PENDING' || previous.approval.S !== input.Item.approval?.S)) {
          throw providerError('ConditionalCheckFailedException')
        }
        items[key] = input.Item
        return input.ReturnValues === 'ALL_OLD' && previous ? { Attributes: previous } : {}
      }
      if (action === 'delete-item') delete items[key]
      if (action === 'update-item') items[key].state = { S: 'PENDING' }
      return {}
    }
    if (service === 'ec2') {
      if (action === 'describe-vpcs') {
        if (preparedNetwork?.vpcDeleted) throw providerError('InvalidVpcID.NotFound')
        return { Vpcs: [preparedNetwork?.vpc ?? { VpcId: network.vpcId, State: 'available', CidrBlock: network.vpcCidr, OwnerId: account }] }
      }
      if (action === 'describe-vpc-attribute') return { VpcId: network.vpcId,
        [input.Attribute[0].toUpperCase() + input.Attribute.slice(1)]: { Value: preparedNetwork ?
          preparedNetwork.dns[input.Attribute[0].toUpperCase() + input.Attribute.slice(1)] : true } }
      if (action === 'describe-internet-gateways') {
        if (preparedNetwork?.gatewayDeleted && input.InternetGatewayIds) throw providerError('InvalidInternetGatewayID.NotFound')
        const row = preparedNetwork?.gateway ?? { InternetGatewayId: network.internetGatewayId, OwnerId: account,
          Attachments: [{ VpcId: network.vpcId, State: 'available' }] }
        return { InternetGateways: preparedNetwork?.gatewayDeleted || input.Filters && !row.Attachments.length ? [] : [row] }
      }
      if (preparedNetwork && action === 'detach-internet-gateway') {
        assert.deepEqual(input, { VpcId: network.vpcId, InternetGatewayId: network.internetGatewayId })
        assert.deepEqual(current.stacks, {}, 'detach after platform and Cell stack removal')
        assert.ok(!preparedNetwork.externalSubnet)
        preparedNetwork.gateway.Attachments = []
        return {}
      }
      if (preparedNetwork && action === 'delete-internet-gateway') {
        assert.deepEqual(input, { InternetGatewayId: network.internetGatewayId })
        assert.equal(preparedNetwork.gateway.Attachments.length, 0)
        preparedNetwork.gatewayDeleted = true
        return {}
      }
      if (preparedNetwork && action === 'delete-vpc') {
        assert.deepEqual(input, { VpcId: network.vpcId })
        assert.equal(preparedNetwork.gatewayDeleted, true)
        preparedNetwork.vpcDeleted = true
        return {}
      }
      if (action === 'describe-availability-zones') return { AvailabilityZones: network.zones.map(ZoneName =>
        ({ ZoneName, RegionName: region, State: 'available', ZoneType: 'availability-zone' })) }
      if (action === 'describe-subnets') {
        const rows = [...subnetData(), ...(preparedNetwork?.externalSubnet ? [preparedNetwork.externalSubnet] : [])]
          .filter(row => !input.SubnetIds || input.SubnetIds.includes(row.SubnetId))
        if (input.SubnetIds && !rows.length) throw providerError('InvalidSubnetID.NotFound')
        return { Subnets: rows }
      }
      if (action === 'describe-route-tables') {
        const main = preparedNetwork ? [{ RouteTableId: 'rtb-3456789a', VpcId: network.vpcId, OwnerId: account,
          Routes: [{ State: 'active', DestinationCidrBlock: network.vpcCidr, GatewayId: 'local' }],
          Associations: [{ Main: true }] }] : []
        const rows = [...main, ...routeData()].filter(row => !input.RouteTableIds || input.RouteTableIds.includes(row.RouteTableId))
        if (input.RouteTableIds && !rows.length) throw providerError('InvalidRouteTableID.NotFound')
        return { RouteTables: rows }
      }
      if (action === 'describe-vpc-endpoints') {
        const rows = gateways().filter(row => !input.VpcEndpointIds || input.VpcEndpointIds.includes(row.VpcEndpointId))
        if (input.VpcEndpointIds && !rows.length) throw providerError('InvalidVpcEndpointId.NotFound')
        return { VpcEndpoints: rows }
      }
      if (action === 'describe-security-groups') {
        const rows = Object.keys(platform()).filter(id => platform()[id].Type === 'AWS::EC2::SecurityGroup' &&
          (!input.GroupIds || input.GroupIds.includes(physical[id]))).map(id =>
          ({ GroupId: physical[id], VpcId: network.vpcId, OwnerId: account }))
        if (input.GroupIds && !rows.length) throw providerError('InvalidGroup.NotFound')
        if (preparedNetwork && !input.GroupIds) rows.push({ GroupId: 'sg-55ffee33', VpcId: network.vpcId, OwnerId: account,
          GroupName: 'default', IpPermissions: [{ IpProtocol: '-1', UserIdGroupPairs: [{ GroupId: 'sg-55ffee33', UserId: account }] }],
          IpPermissionsEgress: [{ IpProtocol: '-1', IpRanges: [{ CidrIp: '0.0.0.0/0' }] }] })
        return { SecurityGroups: rows }
      }
      if (preparedNetwork) {
        if (action === 'describe-network-acls') return { NetworkAcls: [{ OwnerId: account, VpcId: network.vpcId,
          NetworkAclId: 'acl-55667788', IsDefault: true, Entries: [true, false].flatMap(Egress => [[100, 'allow'], [32767, 'deny']]
            .map(([RuleNumber, RuleAction]) => ({ Egress, RuleNumber, RuleAction, Protocol: '-1', CidrBlock: '0.0.0.0/0' }))) }] }
        const emptyCollections = { 'describe-vpn-gateways': 'VpnGateways',
          'describe-egress-only-internet-gateways': 'EgressOnlyInternetGateways', 'describe-nat-gateways': 'NatGateways',
          'describe-transit-gateway-vpc-attachments': 'TransitGatewayVpcAttachments', 'describe-vpc-peering-connections': 'VpcPeeringConnections' }
        if (emptyCollections[action]) return { [emptyCollections[action]]: [] }
      }
      if (action === 'describe-security-group-rules') {
        const rows = Object.entries(platform()).flatMap(([id, row]) => /^AWS::EC2::SecurityGroup(?:Ingress|Egress)$/.test(row.Type) ? [{
          SecurityGroupRuleId: bindings(id), GroupId: bindings(row.Properties.GroupId['Fn::GetAtt'][0]), IsEgress: row.Type.endsWith('Egress'),
          IpProtocol: 'tcp', FromPort: row.Properties.FromPort, ToPort: row.Properties.ToPort,
        }] : [])
        const filtered = input.SecurityGroupRuleIds ? rows.filter(row => input.SecurityGroupRuleIds.includes(row.SecurityGroupRuleId)) :
          rows.filter(row => input.Filters[0].Values.includes(row.GroupId))
        if (input.SecurityGroupRuleIds && !filtered.length) throw providerError('InvalidSecurityGroupRuleId.NotFound')
        return { SecurityGroupRules: filtered }
      }
      if (action === 'describe-network-interfaces') return { NetworkInterfaces: [] }
    }
    if (service === 'acm') {
      if (prepared?.certificateDeleted) throw providerError('ResourceNotFoundException')
      if (prepared && action === 'list-tags-for-certificate') return { Tags: preparedTags(prepared.owner) }
      if (prepared && action === 'delete-certificate') { prepared.certificateDeleted = true; return {} }
      return { Certificate: { CertificateArn: edge.certificateArn, Status: 'ISSUED', NotAfter: '2099-01-01T00:00:00Z',
        DomainName: edge.domain, SubjectAlternativeNames: ['*.' + edge.tenantDomain], ...(prepared && {
          InUseBy: live('FirstOpenSharedAlb') ? [alb] : [], DomainValidationOptions: prepared.records.map(record =>
            ({ ResourceRecord: { Name: record.Name, Type: record.Type, Value: record.ResourceRecords[0].Value } })),
        }) } }
    }
    if (service === 'route53') {
      if (action === 'list-hosted-zones-by-vpc' && preparedNetwork) {
        assert.deepEqual(input, { VPCId: network.vpcId, VPCRegion: region })
        return { HostedZoneSummaries: preparedNetwork.privateZones ?? [] }
      }
      if (prepared?.zoneDeleted) throw providerError('NoSuchHostedZone')
      if (action === 'get-hosted-zone') return { HostedZone: preparedZone }
      if (prepared && action === 'list-tags-for-resource') return { ResourceTagSet: { ResourceId: input.ResourceId, Tags: preparedTags(prepared.owner) } }
      if (prepared && action === 'change-resource-record-sets') {
        const [change] = input.ChangeBatch.Changes
        assert.equal(change.Action, 'DELETE')
        const index = prepared.records.findIndex(record => hash(record) === hash(change.ResourceRecordSet))
        assert.notEqual(index, -1)
        prepared.records.splice(index, 1)
        return {}
      }
      if (prepared && action === 'delete-hosted-zone') { prepared.zoneDeleted = true; return {} }
      if (action === 'list-resource-record-sets') return { IsTruncated: false, ResourceRecordSets: input.MaxItems === '1' ? [alias] :
        [...(live('FirstOpenSharedWebDns') || current.fault === 'dns-collision' ? [alias] : []),
          ...(input.StartRecordName ? [] : (prepared?.records ?? all.shared.records))] }
    }
    if (service === 'ram' && action === 'list-resources' && preparedNetwork) {
      assert.deepEqual(input, { resourceOwner: 'SELF', resourceArns: subnetData().map(row => readArn('ec2', 'subnet/' + row.SubnetId)).sort() })
      return { resources: preparedNetwork.subnetShares ?? [] }
    }
    if (service === 'kms' && current.foundationBase && action === 'list-resource-tags') return { Tags: current.foundationBase.keyTags ?? [] }
    if (service === 'kms' && action === 'list-aliases') {
      const managed = rds.kmsMode === 'aws-managed-default'
      const nativeKeyAvailable = managed && (rds.kmsKeyArn || live('FirstOpenPostgresDatabase') || current.nativeKmsCreated)
      const alias = nativeKeyAvailable ? 'alias/aws/rds' : current.foundationBase?.keyAlias
      return { Aliases: alias ? [{ AliasName: alias, TargetKeyId: effectiveKmsArn.split('/').at(-1) }] :
        managed ? [{ AliasName: 'alias/aws/rds' }] : [], Truncated: false }
    }
    if (service === 'kms') {
      const managed = rds.kmsMode === 'aws-managed-default'
      if (managed && !rds.kmsKeyArn && !live('FirstOpenPostgresDatabase') && !current.nativeKmsCreated) throw providerError('NotFoundException')
      if (managed && live('FirstOpenPostgresDatabase')) current.nativeKmsCreated = true
      return { KeyMetadata: { Arn: effectiveKmsArn, KeyId: effectiveKmsArn.split('/').at(-1), AWSAccountId: account,
        Enabled: true, KeyState: 'Enabled', KeyUsage: 'ENCRYPT_DECRYPT', KeySpec: 'SYMMETRIC_DEFAULT', KeyManager: managed ? 'AWS' : 'CUSTOMER' } }
    }
    if (service === 'iam') {
      const preparedRole = current.foundationBase?.roles?.[input.RoleName]
      const preparedBoundary = current.foundationBase?.boundaries?.[input.PolicyArn]
      if (action === 'get-role' && preparedRole) return { Role: preparedRole }
      if (action === 'get-role-policy' && preparedRole && current.foundationBase?.policies?.[input.RoleName]?.[input.PolicyName]) {
        return { ...input, PolicyDocument: current.foundationBase.policies[input.RoleName][input.PolicyName] }
      }
      if (current.controlFoundation && preparedRole && action === 'list-role-policies') return { PolicyNames: Object.keys(current.foundationBase.policies[input.RoleName] ?? {}), IsTruncated: false }
      if (current.controlFoundation && preparedRole && action === 'list-attached-role-policies') return { AttachedPolicies: [], IsTruncated: false }
      if (current.controlFoundation && preparedRole && action === 'put-role-policy') {
        assert.equal(input.PolicyName, 'TechlongPlatformFoundation')
        if (current.controlFoundation.failPolicy) throw providerError('AccessDeniedException')
        current.foundationBase.policies[input.RoleName][input.PolicyName] = JSON.parse(input.PolicyDocument)
        if (current.controlFoundation.losePolicyAck) throw providerError('OFFLINE_IAM_ACK_LOST')
        return {}
      }
      if (action === 'get-policy' && preparedBoundary) return { Policy: preparedBoundary.policy }
      if (action === 'list-policy-tags' && preparedBoundary) return { Tags: preparedBoundary.tags, IsTruncated: false }
      if (action === 'get-policy-version' && preparedBoundary) return { PolicyVersion: { VersionId: 'v1', Document: preparedBoundary.document } }
      if (opening && [opening.mediaRoleBoundaryArn, opening.tenantExecutionRoleBoundaryArn].includes(input.PolicyArn) && input.PolicyArn) {
        if (action === 'get-policy') return { Policy: { Arn: input.PolicyArn, DefaultVersionId: 'v1', IsAttachable: true } }
        const render = input.PolicyArn === opening.mediaRoleBoundaryArn ? firstOpenMediaBoundaryPolicy : firstOpenTenantExecutionBoundaryPolicy
        if (action === 'get-policy-version') return { PolicyVersion: { VersionId: 'v1', IsDefaultVersion: true,
          Document: render(Object.values(current.controlSim.opening)[0]) } }
      }
      const observed = current.openingIam?.find(item => item.roleArn.endsWith('/' + input.RoleName))
      const managed = current.openingIam?.flatMap(item => item.managedPolicies ?? []).find(item => item.arn === input.PolicyArn)
      if (managed && action === 'get-policy') return { Policy: { Arn: managed.arn, DefaultVersionId: 'v1', IsAttachable: true } }
      if (managed && action === 'get-policy-version') return { PolicyVersion: { VersionId: 'v1', IsDefaultVersion: true,
        Document: current.fault === 'foreign-opening-iam' ? {} : managed.policyDocument } }
      if (action === 'get-role') return { Role: { Arn: [...Object.values(roles), ...Object.values(firstOpen ?? {}).filter(value =>
        typeof value === 'string' && value.startsWith('arn:aws:iam::'))].find(arn => arn.endsWith('/' + input.RoleName)),
      RoleName: input.RoleName, RoleId: 'AROA' + hash(input.RoleName).slice(0, 20).toUpperCase(),
      AssumeRolePolicyDocument: observed?.trustDocument } }
      if (action === 'get-role-policy') return { ...input, PolicyDocument: current.fault === 'foreign-opening-iam' ? {} :
        observed?.policyName === input.PolicyName ? observed.policyDocument ?? observed.policySupplement : {} }
      if (action === 'list-role-policies') return { IsTruncated: false, PolicyNames: observed?.policyName ? [observed.policyName] : [] }
      if (action === 'list-attached-role-policies') return { IsTruncated: false,
        AttachedPolicies: (observed?.managedPolicies ?? []).map(({ arn: PolicyArn }) => ({ PolicyArn })) }
      if (action === 'simulate-principal-policy') {
        const owned = current.foundationBase?.policies?.[input.PolicySourceArn.split('/').at(-1)]?.TechlongPlatformFoundation
        const context = Object.fromEntries((input.ContextEntries ?? []).map(item => [item.ContextKeyName, item.ContextKeyValues]))
        const grants = (statement, action, resource) => statement.Effect === 'Allow' &&
          [statement.Action].flat().includes(action) && [statement.Resource].flat().includes(resource) &&
          Object.entries(statement.Condition?.StringEquals ?? {}).every(([key, value]) => [value].flat().some(entry => context[key]?.includes(entry)))
        return { EvaluationResults: input.ActionNames.map(EvalActionName => ({
          EvalActionName, EvalResourceName: input.ResourceArns[0], EvalDecision: current.fault === 'deny' ? 'explicitDeny' :
            owned && !owned.Statement.some(statement => grants(statement, EvalActionName, input.ResourceArns[0])) ? 'implicitDeny' : 'allowed' })) }
      }
    }
    if (service === 'ecr') {
      if (action === 'describe-repositories') {
        if (current.foundationBase?.repositoryDeleted) throw providerError('RepositoryNotFoundException')
        return { repositories: current.fault === 'no-repository' ? [] : [current.foundationBase?.repository ?? repo] }
      }
      if (action === 'list-tags-for-resource' && current.foundationBase) return { tags: current.foundationBase.repositoryTags ?? [] }
      if (action === 'get-repository-policy' && current.foundationBase) {
        if (!current.foundationBase.repositoryPolicy) throw providerError('RepositoryPolicyNotFoundException')
        return { registryId: account, repositoryName: input.repositoryName, policyText: current.foundationBase.repositoryPolicy }
      }
      if (action === 'set-repository-policy' && current.foundationBase) { current.foundationBase.repositoryPolicy = input.policyText; return {} }
      if (action === 'delete-repository' && current.foundationBase) { assert.equal(input.force, false); current.foundationBase.repositoryDeleted = true; return {} }
      if (action === 'describe-images') {
        if (input.maxResults === 1 && current.foundationBase) return { imageDetails: config.target.release ? [{ imageDigest: config.target.release.image.split('@')[1] }] : [] }
        const tenantRepository = firstOpen?.tenantImage.split('/').slice(1).join('/').split('@')[0]
        if (input.repositoryName === tenantRepository) {
          return { imageDetails: [{ ...repo, repositoryName: tenantRepository, imageDigest: current.fault === 'wrong-tenant-image'
            ? 'sha256:' + '0'.repeat(64) : input.imageIds[0].imageDigest }] }
        }
        return { imageDetails: [{ ...repo, imageDigest: input.imageIds[0].imageDigest }] }
      }
      if (action === 'batch-get-image') {
        const [tenantRegistry, ...path] = firstOpen.tenantImage.split('@')[0].split('/')
        assert.equal(tenantRegistry, `${account}.dkr.ecr.${region}.amazonaws.com`)
        assert.deepEqual(input, { registryId: account, repositoryName: path.join('/'), imageIds: [{ imageDigest: portableTenantDigest }] })
        return { images: [{ registryId: account, repositoryName: input.repositoryName, imageId: { imageDigest: portableTenantDigest },
          imageManifest: current.fault === 'invalid-release-registry-bytes' ? '{}' : portableTenantManifest }] }
      }
    }
    if (service === 'secretsmanager' && action === 'describe-secret') {
      const stripe = Object.values(current.stripeSecrets ?? {}).find(secret => [secret.Name, secret.ARN].includes(input.SecretId))
      if (stripe) {
        const metadata = { ...stripe }
        delete metadata.versions
        return metadata
      }
      if (current.controlFoundation) {
        const state = current.controlFoundation
        const found = [state.master, ...Object.values(state.secrets)].find(row => [row.ARN, row.Name].includes(input.SecretId))
        if (found) { const { value, ...metadata } = found; return metadata }
        if (input.SecretId !== rds.ca.pin.arn && !secrets.some(pin => pin.arn === input.SecretId)) throw providerError('ResourceNotFoundException')
      }
      const pin = secrets.find(pin => pin.arn === input.SecretId)
      assert.ok(pin, input.SecretId)
      return { ARN: pin.arn, KmsKeyId: pin.kmsKeyArn, VersionIdsToStages: current.fault === 'missing-version' ? {} : { [pin.versionId]: ['AWSCURRENT'] },
        ...(pin.arn === rds.ca.pin.arn && current.foundationBase && { Tags: current.foundationBase.caTags }) }
    }
    if (service === 'secretsmanager' && current.controlFoundation && action === 'list-secrets') {
      return { SecretList: Object.values(current.controlFoundation.secrets).map(({ value, ...metadata }) => metadata) }
    }
    if (service === 'secretsmanager' && current.controlFoundation && action === 'create-secret') {
      const state = current.controlFoundation
      if (state.secrets[input.Name]) throw providerError('ResourceExistsException')
      if (state.failSecret === input.Name) throw providerError('AccessDeniedException')
      const row = { Name: input.Name, ARN: readArn('secretsmanager', `secret:${input.Name}-fix001`),
        VersionIdsToStages: { [input.ClientRequestToken]: ['AWSCURRENT'] }, Tags: input.Tags, value: input.SecretString }
      state.secrets[input.Name] = row
      if (state.loseSecretAck === input.Name) throw providerError('OFFLINE_SECRET_ACK_LOST')
      return { ARN: row.ARN, VersionId: input.ClientRequestToken, Name: row.Name }
    }
    if (service === 'secretsmanager' && action === 'get-secret-value') {
      if (current.controlFoundation) {
        const state = current.controlFoundation
        const found = [state.master, ...Object.values(state.secrets)].find(row => row.ARN === input.SecretId)
        if (found) {
          assert.ok(found.VersionIdsToStages[input.VersionId])
          return { ARN: found.ARN, VersionId: input.VersionId, SecretString: found.value }
        }
        if (input.SecretId === rds.ca.pin.arn) {
          assert.equal(input.VersionId, rds.ca.pin.versionId)
          const ca = operation === 'foundation-import' && current.importDb?.wrongCa ? 'synthetic wrong CA' : (await regionalCa(region)).toString('utf8')
          return { ARN: input.SecretId, VersionId: input.VersionId, SecretString: JSON.stringify({ [rds.ca.pin.jsonKey]: ca }) }
        }
      }
      const pin = secrets.find(pin => pin.arn === input.SecretId && pin.versionId === input.VersionId)
      assert.ok(pin?.role)
      const password = 'synthetic-fixture-only-password-' + pin.versionId
      return { ARN: pin.arn, VersionId: pin.versionId,
        SecretString: JSON.stringify({ [pin.jsonKey]: `postgresql://${pin.role}:${password}@${host}/techlong_control?sslmode=verify-full` }) }
    }
    if (service === 'rds') {
      if (action === 'describe-db-engine-versions') return { DBEngineVersions: [{ Engine: 'postgres', EngineVersion: '16.14', Status: 'available' }] }
      if (action === 'describe-db-instances') {
        if (!current.dbPresent) throw providerError('DBInstanceNotFound')
        assert.equal(input.DBInstanceIdentifier, rds.identifier)
        return { DBInstances: [db()] }
      }
      if (action === 'describe-db-parameter-groups') {
        if (!live('FirstOpenPostgresParameters')) throw providerError('DBParameterGroupNotFound')
        return { DBParameterGroups: [{ DBParameterGroupName: physical.FirstOpenPostgresParameters, DBParameterGroupFamily: 'postgres16',
          DBParameterGroupArn: readArn('rds', 'pg:' + physical.FirstOpenPostgresParameters) }] }
      }
      if (action === 'describe-db-subnet-groups') {
        if (input.DBSubnetGroupName && !live('FirstOpenPostgresSubnetGroup')) throw providerError('DBSubnetGroupNotFound')
        const rows = live('FirstOpenPostgresSubnetGroup') ? [{ DBSubnetGroupName: physical.FirstOpenPostgresSubnetGroup, VpcId: network.vpcId,
          DBSubnetGroupArn: readArn('rds', 'subgrp:' + physical.FirstOpenPostgresSubnetGroup),
          Subnets: subnetData().filter(row => !row.MapPublicIpOnLaunch).map(row => ({ SubnetIdentifier: row.SubnetId })) }] : []
        return { DBSubnetGroups: input.DBSubnetGroupName ? rows : [...rows, ...(preparedNetwork?.databaseGroups ?? [])] }
      }
      if (action === 'describe-db-snapshots') return { DBSnapshots: [] }
      if (action === 'describe-db-instance-automated-backups') return { DBInstanceAutomatedBackups: [] }
      if (action === 'modify-db-instance') { current.protected = false; return {} }
      if (action === 'delete-db-instance') { current.dbPresent = false; return { DBInstance: db() } }
    }
    if (service === 'backup' && action === 'list-recovery-points-by-resource') return { RecoveryPoints: [] }
    if (service === 'application-autoscaling' && action === 'describe-scalable-targets') return { ScalableTargets: [] }
    if (service === 'elbv2') {
      if (action === 'describe-trust-stores') {
        if (prepared?.trustDeleted) throw providerError('TrustStoreNotFound')
        return { TrustStores: [{ TrustStoreArn: edge.trustStoreArn, Status: 'ACTIVE', NumberOfCaCertificates: 1 }] }
      }
      if (prepared && action === 'describe-tags') return { TagDescriptions: [{ ResourceArn: input.ResourceArns[0], Tags: preparedTags(prepared.owner) }] }
      if (prepared && action === 'describe-trust-store-associations') return { TrustStoreAssociations: [
        ...(live('FirstOpenSharedControlListener') ? [{ ResourceArn: listener(8443) }] : []),
        ...(prepared.foreignListener ? [{ ResourceArn: prepared.foreignListener }] : []),
      ] }
      if (prepared && action === 'delete-trust-store') { prepared.trustDeleted = true; return {} }
      if (action === 'describe-load-balancers') {
        if (!live('FirstOpenSharedAlb')) throw providerError('LoadBalancerNotFound')
        return { LoadBalancers: [{ LoadBalancerArn: alb, Type: 'application', Scheme: 'internet-facing', IpAddressType: 'ipv4',
          State: { Code: 'active' }, VpcId: network.vpcId, DNSName: albDns, CanonicalHostedZoneId: alias.AliasTarget.HostedZoneId,
          CreatedTime: at, SecurityGroups: [physical.FirstOpenSharedAlbSecurityGroup],
          AvailabilityZones: subnetData().filter(row => row.MapPublicIpOnLaunch).map(row => ({ SubnetId: row.SubnetId })) }] }
      }
      if (action === 'describe-listeners') {
        if (!live('FirstOpenSharedAlb')) throw providerError('ListenerNotFound')
        const ports = [443, ...(live('FirstOpenSharedControlListener') ? [8443] : [])]
        return { Listeners: ports.filter(port => !input.ListenerArns || input.ListenerArns.includes(listener(port))).map(port =>
          ({ ListenerArn: listener(port), LoadBalancerArn: alb, Port: port, Protocol: 'HTTPS', DefaultActions: fixedResponse })) }
      }
      if (action === 'describe-target-groups') {
        if (!live('FirstOpenSharedWebTargetGroup')) throw providerError('TargetGroupNotFound')
        return { TargetGroups: [{ TargetGroupArn: tg, VpcId: network.vpcId, LoadBalancerArns: [alb] }] }
      }
      if (action === 'describe-target-health') return { TargetHealthDescriptions: webTargets().map(({ ip, state }) =>
        ({ Target: { Id: ip, Port: 3000 }, TargetHealth: { State: state } })) }
      if (action === 'describe-rules') {
        if (!live('FirstOpenSharedWebListenerRule') && input.RuleArns) throw providerError('RuleNotFound')
        const conditions = platform().FirstOpenSharedWebListenerRule?.Properties.Conditions
        if (input.ListenerArn === listener(8443)) return { Rules: [
          { RuleArn: listener(8443).replace(':listener/', ':listener-rule/') + '/0000000000000001', IsDefault: true },
          ...(current.foreignManagementRule ? [{ RuleArn: current.foreignManagementRule, IsDefault: false }] : []),
        ] }
        return { Rules: conditions && input.ListenerArn !== listener(8443) ? [{ RuleArn: ruleArn, Conditions: conditions,
          Actions: current.rule ?? [{ Type: 'forward', TargetGroupArn: tg }] }] : [] }
      }
      if (action === 'modify-rule') { current.rule = input.Actions; return {} }
    }
    if (service === 's3api') {
      if (action === 'head-object' && input.Bucket === firstOpen?.baselineBucket) {
        const [kind, object] = Object.entries(FIRST_OPEN_BASELINE_OBJECTS).find(([, object]) => object.key === input.Key)
        assert.equal(input.ExpectedBucketOwner, account)
        assert.equal(input.VersionId, opening.baselineVersions[kind])
        return { ContentLength: object.bytes, VersionId: current.fault === 'wrong-baseline-version' ? 'other' : input.VersionId }
      }
      if (action === 'list-buckets') return { Buckets: live('FirstOpenSharedTenantFiles') ? [{ Name: names.mediaBucket, CreationDate: at }] : [] }
      if (!live('FirstOpenSharedTenantFiles')) throw providerError('NoSuchBucket')
      if (action === 'get-bucket-location') return { LocationConstraint: region === 'us-east-1' ? null : region }
      if (action === 'get-public-access-block') return { PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true,
        BlockPublicPolicy: true, RestrictPublicBuckets: true } }
      if (action === 'get-bucket-policy') throw providerError('NoSuchBucketPolicy')
      if (action === 'get-object-lock-configuration') throw providerError('ObjectLockConfigurationNotFoundError')
      if (action === 'list-object-versions') return { Versions: [], DeleteMarkers: [], IsTruncated: false }
      if (action === 'list-objects-v2') return { Contents: [], IsTruncated: false }
      if (action === 'list-multipart-uploads') return { Uploads: [], IsTruncated: false }
    }
    if (service === 'cloudfront') {
      const Id = physical.FirstOpenSharedTenantMediaDistribution, origin = physical.FirstOpenSharedTenantMediaOrigin
      const FunctionARN = `arn:aws:cloudfront::${account}:function/${names.mediaViewer}`
      const distribution = { Id, Status: 'Deployed', DomainName: new URL(outputPairs.FirstOpenSharedTenantMediaUrl).hostname,
        ARN: `arn:aws:cloudfront::${account}:distribution/${Id}`, DistributionConfig: { Origins: { Items: [{
          DomainName: `${names.mediaBucket}.s3.${region}.amazonaws.com`, OriginAccessControlId: origin }] },
        DefaultCacheBehavior: { FunctionAssociations: { Items: [{ EventType: 'viewer-request', FunctionARN }] } } } }
      if (action === 'get-distribution') {
        if (!live('FirstOpenSharedTenantMediaDistribution')) throw providerError('NoSuchDistribution')
        return { Distribution: distribution }
      }
      if (action === 'get-origin-access-control') {
        if (!live('FirstOpenSharedTenantMediaOrigin')) throw providerError('NoSuchOriginAccessControl')
        return { OriginAccessControl: { Id: origin, OriginAccessControlConfig: { Name: names.mediaOrigin } } }
      }
      if (action === 'describe-function') {
        if (!live('FirstOpenSharedTenantMediaViewer')) throw providerError('NoSuchFunctionExists')
        return { FunctionSummary: { Name: names.mediaViewer, FunctionMetadata: { FunctionARN, CreatedTime: at } } }
      }
    }
    if (service === 'ecs') {
      if (action === 'describe-services') return live('Service') ? { services: [serviceRow()] } :
        { services: [], failures: [{ reason: 'MISSING', arn: input.services[0] }] }
      if (action === 'describe-task-definition') {
        const rollout = current.webRollout
        const nextArn = rollout && bindings('TaskDefinition').replace(/:\d+$/, ':' + ((current.revision ?? 1) + 1))
        const candidate = nextArn && input.taskDefinition === nextArn
        const props = candidate ? rollout.next.template.Resources.TaskDefinition.Properties :
          platform().TaskDefinition?.Properties ?? current.retainedTaskDefinition
        if (!props) throw providerError('ClientException', 'Unable to describe task definition.')
        const container = props.ContainerDefinitions[0]
        const health = container.HealthCheck
        return { taskDefinition: { taskDefinitionArn: candidate ? nextArn : bindings('TaskDefinition'), family: props.Family, status: current.taskStatus ?? 'ACTIVE', networkMode: props.NetworkMode,
          executionRoleArn: props.ExecutionRoleArn, taskRoleArn: props.TaskRoleArn, requiresCompatibilities: props.RequiresCompatibilities, cpu: props.Cpu, memory: props.Memory,
          containerDefinitions: [{ name: 'web', image: container.Image, command: container.Command,
            ...(health && { healthCheck: { command: health.Command, interval: health.Interval, timeout: health.Timeout,
              retries: health.Retries, startPeriod: health.StartPeriod } }),
            environment: container.Environment.map(({ Name: name, Value: value }) => ({ name, value })),
            secrets: container.Secrets.map(({ Name: name, ValueFrom: valueFrom }) => ({ name, valueFrom })) }] } }
      }
      if (action === 'list-tasks') return { taskArns: live('Service') && input.cluster === cluster(names.cluster) && current.scaled !== 0
        ? webTasks().map(row => row.taskArn) : [] }
      if (action === 'get-task-protection') return { protectedTasks: input.tasks.map(taskArn => ({
        taskArn, protectionEnabled: current.openingProtected === true,
      })) }
      if (action === 'describe-tasks') return !live('Service') ? { tasks: [], failures: [{ arn: activeTask(), reason: 'MISSING' }] } :
        { tasks: webTasks().filter(row => input.tasks.includes(row.taskArn)) }
      if (action === 'list-services') return { serviceArns: live('Service') && input.cluster === cluster(names.cluster) ? [svc] : [] }
      if (action === 'list-task-definitions') return { taskDefinitionArns: input.status === (current.taskStatus ?? 'ACTIVE') &&
        (web() || current.retainedTaskDefinition) ? [bindings('TaskDefinition')] : [] }
      if (action === 'deregister-task-definition') { current.taskStatus = 'INACTIVE'; return {} }
      if (action === 'delete-task-definitions') { delete current.retainedTaskDefinition; return { failures: [] } }
      if (action === 'describe-clusters') {
        const id = input.clusters[0]
        const found = Boolean(id === cluster(names.cluster) ? current.stacks.platform : current.stacks.cell)
        return found ? { clusters: [{ clusterArn: id, status: 'ACTIVE', runningTasksCount: id === cluster(names.cluster) && live('Service') && current.scaled !== 0 ? 1 : 0,
          pendingTasksCount: 0, activeServicesCount: id === cluster(names.cluster) && live('Service') ? 1 : 0, registeredContainerInstancesCount: 0 }] } :
          { clusters: [], failures: [{ reason: 'MISSING', arn: id }] }
      }
      if (action === 'update-service') { current.scaled = input.desiredCount; return { service: serviceRow() } }
    }
    assert.fail(`unexpected provider request ${service}/${action} ${JSON.stringify(input)}`)
  }

  const save = () => writeFile(filename, JSON.stringify(all), 'utf8')
  let pending = Promise.resolve()
  function request(service, action, input = {}, requestRegion = region) {
    const result = pending.then(async () => {
      assert.ok(requestRegion === region || requestRegion === 'us-east-1' && ['cloudfront', 'route53', 's3api'].includes(service))
      const logged = Object.hasOwn(input, 'SecretString') ? { ...input, SecretString: '[synthetic secret redacted]' } : input
      all.calls.push({ entry: operation, environment: scope.environment, operation: service + ':' + action, input: logged })
      try { return await respond(service, action, input) } catch (error) {
        if (error.code === 'ERR_ASSERTION') all.unexpected.push(error.message)
        throw error
      } finally { await save() }
    })
    pending = result.catch(() => {})
    return result
  }
  const fetch = async (url, options) => {
    const env = Object.fromEntries(web().Environment.map(({ Name, Value }) => [Name, Value]))
    Object.assign(env, portableWebInjectedSecrets(env, web().Secrets.map(({ Name }) => Name)))
    const policy = ingressPolicy(env, { host: '0.0.0.0', port: 3000 })
    const headers = { host: url.host, 'x-forwarded-proto': 'https', 'x-forwarded-port': '443' }
    const status = checkIngress({ headers, rawHeaders: Object.entries(headers).flat(), method: options.method, url: url.pathname }, policy)
    assert.equal(status, 0)
    assert.equal(options.redirect, 'manual')
    all.webReads.push({ environment: scope.environment, origin: url.origin, path: url.pathname, image: web().Image })
    await save()
    if (url.pathname === '/login') return new Response('登录')
    const json = value => Response.json(value, { headers: { 'cache-control': 'no-store' } })
    if (url.pathname === '/api/health') return Response.json({ data: { service: 'saas-platform', status: 'ok' } }, { headers: {
      'cache-control': 'no-store', ...(env.TECHLONG_PLATFORM_WEB_READINESS === 'v1' && { 'x-techlong-web-readiness': 'v1' }),
    } })
    if (!config.controlPreparation) assert.equal(options.headers.cookie, sessionCookie)
    const record = current.controlSim?.record ?? config.controlReceipt.record
    assert.equal(url.pathname, `/api/workspaces/${record.workspaceId}/purchase-orders/${record.orderId}`)
    if (acceptanceRecovery && current.acceptanceReadbackDenied) return new Response(null, { status: 503 })
    if (current.controlSim) {
      const session = current.controlSim.session
      if (!session || session.expiresAt <= now() || session.tokenHash !== sha256(options.headers.cookie.slice('saas_session='.length))) {
        return Response.json({ success: false }, { status: 401, headers: { 'cache-control': 'no-store' } })
      }
    }
    if (options.headers['x-techlong-stripe-drain'] === 'readback-v1') {
      assert.equal(env.TECHLONG_PLATFORM_STRIPE_DRAIN_FIXTURE, record.orderId.slice(4))
      assert.equal(env.TECHLONG_PLATFORM_STRIPE_ACCEPT_NEW_CHECKOUTS, 'false')
      const { purchaseOrders = [], paymentCheckouts = [], paymentEvents = [], controlSim } = current
      const fixtureOrder = controlSim.acceptanceOrder
      const ready = fixtureOrder?.id === record.orderId && !fixtureOrder.session && !fixtureOrder.intent &&
        !purchaseOrders.some(row => row.provider === 'stripe' && ['draft', 'checkout_pending'].includes(row.status)) &&
        !paymentCheckouts.some(row => row.provider === 'stripe' && ['creating', 'open'].includes(row.status)) &&
        !paymentEvents.some(row => row.provider === 'stripe' && ['pending', 'failed'].includes(row.status))
      return Response.json({ ready, mode: env.TECHLONG_PLATFORM_STRIPE_MODE, taskArn: activeTask(),
        taskDefinitionArn: bindings('TaskDefinition'), ...current.stripeDrainHttpIdentity },
        { status: ready ? 200 : 409, headers: { 'cache-control': 'no-store' } })
    }
    return json({ success: true, error: null, data: { ...record, id: record.orderId, status: record.orderStatus } })
  }
  const readDatabase = async (binding, dbRegion) => {
    assert.deepEqual([binding.host, binding.resourceId, dbRegion], [host, dbi, region])
    all.databaseReads++
    await save()
    return { children: 0, ambiguous: 0, running: 0, payments: 0, active: 0, connected: 0,
      databaseNames: ['postgres', 'rdsadmin', 'techlong_control', ...current.databases] }
  }
  let readers = Promise.resolve()
  async function connectControl(binding) {
    assert.deepEqual([binding.host, binding.database], [host, 'techlong_control'])
    if (current.controlFoundation?.databaseFailure) throw Object.assign(Error('synthetic private database failure'), { code: current.controlFoundation.databaseFailure })
    let tx, readOnly, explicitPath, mutatedReleaseDdl, mutatedHistory
    const role = binding.role
    all.databaseReads++
    return {
      async query(sql, args) {
        if (sql.startsWith('BEGIN')) {
          readOnly = sql.endsWith('READ ONLY')
          tx = structuredClone(current.controlSim ?? { writes: 0, roles: [] })
          mutatedReleaseDdl = false
          mutatedHistory = false
          return {}
        }
        if (sql.startsWith('SET LOCAL search_path = ')) {
          explicitPath = sql.split(';')[0].slice('SET LOCAL search_path = '.length).split(', ')
          return {}
        }
        if (sql === 'ROLLBACK' || sql.startsWith('SET LOCAL')) {
          if (sql === 'ROLLBACK' && mutatedReleaseDdl) all.controlReleaseDdlMutationOutcome = 'rolled-back'
          if (sql === 'ROLLBACK' && mutatedHistory) current.controlHistoryMutationOutcome = 'rolled-back'
          return {}
        }
        if (sql.startsWith('SELECT pg_catalog.current_schema() AS schema')) {
          assert.deepEqual(explicitPath, ['public', 'pg_temp'])
          return { rows: [{ schema: explicitPath[0], first: explicitPath.includes('pg_catalog') ? explicitPath[0] : 'pg_catalog' }] }
        }
        if (sql.startsWith('SELECT current_database() AS db')) return { rows: [{ db: 'techlong_control', login: role, role, version: '160014',
          port: 5432, tls: true, recovery: false, read_only: readOnly ? 'on' : 'off', db_oid: '16414' }] }
        if (sql.startsWith("SELECT to_regclass('public.schema_migrations')")) return { rows: [{ has_ledger: Boolean(tx.ledger), schemas: '0',
          public_objects: tx.ledger ? '42' : current.fault === 'nonempty' ? '1' : '0' }] }
        if (sql.startsWith('SELECT rolname')) return { rows: tx.roles.filter(row => args[0].includes(row.name)) }
        if (sql.startsWith('SELECT pg_try_advisory_xact_lock')) return { rows: [{ locked: true }] }
        if (sql.startsWith('SELECT filename, checksum')) {
          if (mutatedHistory) {
            const before = current.controlSim.businessTables
            assert.deepEqual(controlHistoryReadback(tx.businessTables, before), controlHistoryReadback(before),
              'CONTROL_HISTORY_UNEXPECTED_CHANGE')
          }
          return { rows: [...tx.ledger].sort((a, b) => a.filename.localeCompare(b.filename)) }
        }
        if (sql === 'SELECT tables FROM offline_control_history') {
          assert.equal(readOnly, true)
          return { rows: [{ tables: structuredClone(tx.businessTables) }] }
        }
        if (sql.includes('AS "validKey"') && sql.includes('pg_catalog.pg_index')) return { rows: [{
          validKey: tx.stripeIndex !== 'missing', predicate: tx.stripeIndex === 'partial' ? "(order_type = 'new_subscription'::text)" : null,
        }] }
        if (sql.includes('AS "stripeWebAcl"') && sql.includes('AS "stripeWebhookAcl"')) {
          if (args[0] !== 'techlong_platform_web_acceptance_v1' || args[1] !== 'techlong_sandbox_first_purchase_webhook') {
            throw Error('OFFLINE_CONTROL_STRIPE_ROLE_BINDINGS')
          }
          return { rows: [{ stripeWebAcl: tx.stripeWebAcl === true, stripeWebhookAcl: tx.stripeWebhookAcl === true }] }
        }
        if (sql.includes('AS "confirmationAcl"')) return { rows: [{ confirmationAcl: tx.stripeConfirmationAcl === true }] }
        if (sql.includes('AS "originalEventAcl"') && sql.includes('AS "reviewAcl"')) {
          assert.deepEqual(args, ['techlong_platform_web_acceptance_v1', 'techlong_sandbox_first_purchase_webhook'])
          return { rows: [{ originalEventAcl: tx.stripeOriginalEventAcl === true,
            reviewAcl: tx.stripeReviewAcl === true && tx.stripeWebReviewWrite !== true }] }
        }
        if (sql.includes('AS "paymentOwnerMatches"') && sql.includes('AS "columnAclExact"')) {
          const [web, expected] = args
          const { owner, table, columns, member } = tx.paymentAcl
          const relevant = entry => [web, 'PUBLIC'].includes(entry.grantee)
          const direct = entry => entry.grantee === web && entry.grantor === role && !entry.grantable
          const wholeTable = privilege => table.some(entry => relevant(entry) && entry.privilege === privilege)
          return { rows: [{ tableOid: '16422', paymentOwnerMatches: owner === role, directRole: !member,
            tableSelect: wholeTable('SELECT'), legacyGrant: table.some(entry => direct(entry) && entry.privilege === 'SELECT'),
            tableAclExact: table.filter(relevant).every(entry => direct(entry) && entry.privilege === 'SELECT'),
            columnAclExact: columns.filter(relevant).every(entry => direct(entry) &&
              (entry.privilege === 'SELECT' ? expected.includes(entry.column) : ['INSERT', 'UPDATE'].includes(entry.privilege))),
            selectCoverage: expected.every(column => wholeTable('SELECT') ||
              columns.some(entry => relevant(entry) && entry.column === column && entry.privilege === 'SELECT')) }] }
        }
        if (sql.includes('AS "signedEventAcl"')) {
          assert.deepEqual(args, ['techlong_platform_web_acceptance_v1', 'techlong_sandbox_first_purchase_webhook'])
          const acl = tx.paymentAcl
          const signed = 'stripe_original_event_sha256'
          const access = (role, privilege) => [...acl.table, ...acl.columns.filter(row => row.column === signed)]
            .some(row => [role, 'PUBLIC'].includes(row.grantee) && row.privilege === privilege)
          const permitted = !acl || access(args[1], 'SELECT') && access(args[1], 'UPDATE') &&
            !['SELECT', 'INSERT', 'UPDATE'].some(privilege => access(args[0], privilege))
          return { rows: [{ signedEventAcl: tx.stripeSignedEventAcl === true &&
            permitted && tx.stripeSignedPurchaseExecute === true && tx.stripeSignedWebAccess !== true && tx.stripeSignedPublicExecute !== true }] }
        }
        if (sql.includes('AS "adminAcl"') && sql.includes('AS "adminGuard"')) {
          const [web, tables, grants, guarded, sha256, , admissionSha256, entitlementSha256, scopeSha256] = args
          const expected = JSON.parse(grants)
          const acl = tx.webAdministrationGrants ?? []
          const direct = acl.filter(row => tables.includes(row.table) && [web, 'PUBLIC'].includes(row.grantee))
          const guard = tx.webAdministrationGuard
          return { rows: [{ adminAcl: tables.every(table => tx.tables.some(row => row.name === table && row.schema === 'public')) &&
            expected.every(row => effectivePrivilege(acl, web, row.table_name, row.operation, row.column_name)) &&
            direct.every(row => row.grantee === web && row.grantor === 'techlongadmin' && !row.grantable && expected.some(e =>
              e.table_name === row.table && e.operation === row.operation && (!e.column_name || e.column_name === row.column))),
          adminGuard: guard?.trigger === true && guard.invoker === true && !guard.publicExecute && guard.sha256 === sha256 &&
            guard.admissionRestricted && guard.admissionSha256 === admissionSha256 &&
            guard.entitlement?.installed && guard.entitlement.bodySha256 === entitlementSha256 &&
            guard.entitlement.validatorSha256 === scopeSha256 &&
            JSON.stringify(guard.tables) === JSON.stringify([...guarded].sort()) }] }
        }
        if (sql.includes('AS "entitlementScopeValid"')) return { rows: [{ entitlementScopeValid: validEntitlementHistory(tx) }] }
        if (sql.startsWith('SELECT\n  pg_catalog.to_regnamespace(\'deployment_release\')')) return { rows: [{
          present: Boolean(tx.releaseDirectory), ownerExists: tx.roles.some(row => row.name === args[0]),
          owner: tx.releaseDirectory?.owner, ownerRestricted: tx.roles.some(row => row.name === args[0] && !row.login),
          noPublicSchema: tx.releaseDirectory?.noPublic, noPublicTables: tx.releaseDirectory?.noPublicTables,
        }] }
        if (sql.startsWith('SELECT c.relname AS relation, a.attname AS name, pg_catalog.format_type')) {
          return { rows: Object.values(tx.releaseDirectory.tables).flatMap(row => row.columns) }
        }
        if (sql.startsWith('SELECT t.relname AS relation, c.conname AS name, c.contype AS kind')) {
          return { rows: Object.values(tx.releaseDirectory.tables).flatMap(row => row.constraints) }
        }
        if (sql.includes('AS "webLimited"') && sql.includes('deployment_release.releases')) return { rows: [{ webLimited: true }] }
        if (sql.includes('AS "paymentColumns"') && sql.includes('AS "retryRoutines"')) return { rows: [{
          paymentColumns: tx.paymentRecovery ? 3 : 0, currentIndexes: tx.paymentRecovery ? 3 : 0,
          retryRoutines: tx.paymentRecovery ? 2 : 0,
        }] }
        if (sql.includes('AS "claimColumns"') && sql.includes('AS "writerLimited"')) {
          assert.match(sql, /has_column_privilege\(\$2,a\.attrelid,a\.attnum,'SELECT'\)/)
          assert.equal(args[1], 'techlong_saas_first_open_writer')
          const checked = JSON.parse(args[0])
          const missing = checked.filter(({ relation, column }) => !tx.writerSelect?.[relation]?.includes(column))
          const reads = all.controlWriterClaimAclReads ??= []
          reads.push({ readOnly, checked: checked.map(({ relation, column }) => `${relation}.${column}`),
            missing: missing.map(({ relation, column }) => `${relation}.${column}`) })
          return { rows: [{ claimColumns: checked.length - missing.length, writerLimited: !tx.writerExecutionTableWrite }] }
        }
        if (sql.includes('AS "tenantNamespaceGuard"')) return { rows: [{ tenantNamespaceGuard: tx.tenantNamespaceGuard === args[0] }] }
        if (/^select document \|\| jsonb_build_object\('status',\s*status\) (?:AS|as) result/.test(sql) ||
          sql.startsWith("SELECT document || jsonb_build_object('status',status) AS result")) {
          assert.ok(tx.releaseDirectory?.tables.releases, 'OFFLINE_CONTROL_RELEASE_TABLE_MISSING')
          const [id, product, component, version, repository, manifest] = args
          if (readOnly) all.controlIndependentReleaseReads = (all.controlIndependentReleaseReads ?? 0) + 1
          return { rows: (tx.releases ?? []).filter(row => row.id === id || row.productId === product && row.component === component &&
            (row.version === version || repository && row.status === 'ecr_verified' && row.image.repository === repository &&
              row.image.manifestDigest === manifest)).map(result => ({ result })) }
        }
        if (sql.startsWith('SELECT NOT EXISTS (') && sql.includes('public.first_open_executions e')) {
          return { rows: [{ ready: current.fault !== 'unresolved-legacy-execution' }] }
        }
        if (sql.includes('AS snapshots,') && sql.includes('deployment_tenant_payment_bindings')) {
          return { rows: [{ snapshots: tx.approvalSnapshot ? 5 : 0, immutable: Boolean(tx.approvalSnapshot),
            paymentRead: Boolean(tx.tenantPaymentBindings), paymentWrite: false }] }
        }
        if (sql.startsWith('WITH routines AS (') && sql.includes('public.register_tenant_payment_authorization')) {
          return { rows: [{ routines: tx.tenantPaymentAuthorization ? 2 : 0, secured: true, scoped: true, webNoDirectWrite: true,
            exactBodies: current.fault !== 'tampered-payment-authorization' &&
              tx.tenantPaymentAuthorization?.every((checksum, index) => checksum === args[index + 4]) === true }] }
        }
        if (sql.includes("to_regclass('public.deployment_tenant_retirements') IS NOT NULL AS present")) {
          return { rows: [{ present: Boolean(tx.tenantRetirements), fences: tx.tenantRetirements ? 3 : 0, noRuntimeWrite: true }] }
        }
        if (sql.includes("to_regclass('public.deployment_failed_tenant_retirements') IS NOT NULL AS present")) {
          return { rows: [{ present: Boolean(tx.failedTenantRetirementGuard), fences: tx.failedTenantRetirementGuard ? 6 : 0,
            noRuntimeWrite: true, exactGuard: tx.failedTenantRetirementGuard === args[2] }] }
        }
        if (sql.startsWith('SELECT attname AS name')) return { rows: args[0].map(name => ({ name, optional: true,
          type: /_pid$|_code$/.test(name) ? 'integer' : /_at$/.test(name) ? 'bigint' : 'text' })) }
        if (sql.startsWith('SELECT t.relname AS relation')) return { rows: args[0].map(name => ({ name, validated: true,
          relation: name.startsWith('first_open_execution_events') ? 'first_open_execution_events' : 'first_open_executions',
          type: name.endsWith('_key') ? 'u' : 'c', definition: name.endsWith('_key') ? 'UNIQUE (dispatch_task_arn)' :
            'web_child dispatch_task_definition_arn CHILD_PROCESS_CREATION_FAILED' })) }
        if (sql.startsWith('SELECT o.workspace_id')) {
          assert.ok(role === 'techlong_platform_web_acceptance_v1' || role === 'techlongadmin')
          assert.deepEqual(args, [tx.record.workspaceId, tx.record.orderId])
          if (role !== 'techlongadmin') {
            const { table, columns } = tx.paymentAcl
            assert.ok(['id', 'status', 'workspace_id'].every(column =>
              [...table, ...columns.filter(row => row.column === column)].some(row =>
                [role, 'PUBLIC'].includes(row.grantee) && row.privilege === 'SELECT')))
          }
          return { rows: [tx.record] }
        }
        if (sql.startsWith('SELECT c.relname AS name, n.nspname AS schema')) {
          assert.deepEqual(explicitPath, ['pg_catalog', 'public'])
          if (readOnly) all.controlIndependentSchemas = (all.controlIndependentSchemas ?? 0) + 1
          return { rows: tx.tables.filter(row => args[0].includes(row.name)) }
        }
        if (sql.startsWith('SELECT id, key, kind, expected_account_id AS account')) {
          if (readOnly) all.controlIndependentEnvironmentReads = (all.controlIndependentEnvironmentReads ?? 0) + 1
          return { rows: tx.environments.filter(row => row.status === 'active' || args[0].includes(row.id)) }
        }
        if (sql.startsWith('SELECT s.expires_at::text')) {
          const [user, workspaceId, orderId, tokenHash, id, email] = args
          assert.deepEqual([user, workspaceId, orderId, email], [tx.user.id, tx.record.workspaceId, tx.record.orderId, tx.user.email])
          const session = tx.session
          if (session) assert.deepEqual([session.id, session.user], [id, user])
          return { rows: [{ expiresAt: session ? String(session.expiresAt) : null,
            issuedAt: session ? String(session.issuedAt) : null, tokenMatches: session?.tokenHash === tokenHash }] }
        }
        if (sql.startsWith("SELECT policy::jsonb->'firstOpenEnvironment'")) {
          const row = tx.environments.find(row => row.id === args[0] && row.status === 'active')
          return { rows: row ? [{ binding: tx.opening?.[row.id] }] : [] }
        }
        if (sql.startsWith('SELECT worker_role_arn AS "workerRoleArn"')) return { rows: tx.cellBinding ? [tx.cellBinding] : [] }
        if (sql.includes("to_regclass('public.deployment_first_open_resource_bindings') IS NOT NULL AS present")) {
          return { rows: [{ present: Boolean(tx.resourceMigration), readable: Boolean(tx.resourceMigration), writable: false,
            writerCallable: Boolean(tx.resourceBindingRoutine), readerCallable: false, writerDirectWrite: false }] }
        }
        if (sql.startsWith('SELECT pg_catalog.to_regnamespace')) {
          return { rows: [{ schema_exists: Boolean(tx.purchase?.schema), owner_exists: Boolean(tx.purchase?.owner) }] }
        }
        if (sql.startsWith('SELECT pg_catalog.pg_get_userbyid(n.nspowner)')) {
          const { purchase } = tx
          assert.ok(purchase.schema && purchase.table)
          return { rows: [{ schema_owner: purchase.owner, table_owner: purchase.owner, relkind: 'r', owner_restricted: true,
            runtime_usage: true, runtime_schema_write: false, schema_acl_drift: false, table_acl_drift: false, runtime_private_access: false }] }
        }
        if (sql.startsWith('SELECT a.attname AS name, a.atttypid')) {
          assert.deepEqual(args, ['platform_first_purchase.order_scope'])
          const columns = ['order_id', 'environment_id', 'release_id']
          if (tx.purchase.recoveryColumn) columns.push('checkout_request_sha256')
          return { rows: columns.map((name, index) => ({ name, plain_text: true, required: index < 3,
            has_default: false, identity: '', generated: '' })) }
        }
        if (sql.startsWith('SELECT c.conname AS name, c.contype')) {
          assert.deepEqual(args, ['platform_first_purchase.order_scope'])
          const constraints = [{ name: 'order_scope_pkey', kind: 'p', validated: true, definition: 'PRIMARY KEY (order_id)' }]
          if (tx.purchase.recoveryColumn && !tx.purchase.missingRecoveryConstraint) {
            constraints.push({ name: 'order_scope_checkout_request_sha256_check', kind: 'c', validated: true,
              no_inherit: false, expression: "(checkout_request_sha256 ~ '^[a-f0-9]{64}$'::text)" })
          }
          return { rows: constraints }
        }
        if (sql.startsWith('SELECT p.proname AS name FROM pg_catalog.pg_proc')) {
          assert.deepEqual(args, ['platform_first_purchase'])
          return { rows: Object.keys(tx.purchase.routines).map(name => name.split('.')[1]).sort().map(name => ({ name })) }
        }
        if (sql.startsWith('SELECT p.prosrc AS source')) {
          const [signature, role, other] = args
          const routine = tx.purchase?.routines?.[signature.split('(')[0]]
          return { rows: routine ? [{ ...routine, owner: tx.purchase.owner, allowed: routine.role === role,
            other_allowed: routine.role === other, routine_acl_drift: !routine.revoked || Boolean(routine.foreignGrant) }] : [] }
        }
        if (sql.includes('AS "purchaseOrders"') && sql.includes('AS "checkouts"') && sql.includes('AS "webhooks"')) {
          assert.equal(readOnly, true)
          const [orderId, workspaceId, paymentId, user, email, amount, currency] = args
          const order = tx.acceptanceOrder, payment = tx.acceptancePayment
          const checkouts = current.paymentCheckouts ?? [], webhooks = current.paymentEvents ?? []
          const acceptanceVerified = order?.id === orderId && order.workspaceId === workspaceId &&
            order.paymentId === paymentId && order.user === user && order.amount === amount && order.currency === currency &&
            order.status === 'draft' && ['manual','stripe'].includes(order.provider) && !order.session && !order.intent &&
            payment?.id === paymentId && payment.workspaceId === workspaceId && payment.user === user &&
            payment.amount === amount && payment.currency === currency && payment.method === 'manual' && !payment.intent &&
            tx.user?.id === user && tx.user.email === email && tx.acceptanceWorkspace?.id === workspaceId &&
            tx.acceptanceWorkspace.owner === user && tx.acceptanceMember?.workspaceId === workspaceId &&
            tx.acceptanceMember.user === user && !checkouts.some(row => row.paymentId === paymentId) &&
            !webhooks.some(row => row.orderId === orderId)
          const pending = row => row?.provider === 'stripe' && ['draft','checkout_pending'].includes(row.status)
          return { rows: [{ acceptanceVerified,
            purchaseOrders: (current.purchaseOrders ?? []).filter(pending).length + Number(!acceptanceVerified && pending(order)),
            checkouts: checkouts.filter(row => row.provider === 'stripe' && ['creating','open'].includes(row.status)).length,
            webhooks: webhooks.filter(row => row.provider === 'stripe' && ['pending','failed'].includes(row.status)).length,
            ...current.stripeDrainCounts,
          }] }
        }
        if (sql.includes('AS "stripeDrainAcl"')) return { rows: [{ stripeDrainAcl: tx.stripeDrainAcl === true }] }
        if (sql.includes("t.tgname = 'platform_legacy_web_opening_fence'")) {
          return { rows: tx.legacyOpeningTrigger === true ? [{ body: tx.legacyOpeningBody, valid: true }] : [] }
        }
        if (sql.includes('AS "legacyOpeningIdle"')) return { rows: [{ legacyOpeningIdle:
          !current.legacyOpeningBusy && !(current.legacyOpeningArrivesOnLock && tx.legacyOpeningTableLocked) }] }
        assert.equal(readOnly, false, 'unexpected SQL in READ ONLY')
        if (/^GRANT SELECT \(.+\) ON public\.(users|workspaces|workspace_members|payment_records) TO "techlong_sandbox_first_purchase_webhook"$/.test(sql))
          tx.stripeDrainAcl = true
        if (sql === 'LOCK TABLE public.first_open_executions IN SHARE ROW EXCLUSIVE MODE NOWAIT') tx.legacyOpeningTableLocked = true
        if (sql.startsWith('CREATE FUNCTION public.platform_legacy_web_opening_fence()')) {
          assert.equal(tx.legacyOpeningTableLocked, true)
          tx.legacyOpeningBody = /\$fence\$([\s\S]+)\$fence\$/.exec(sql)?.[1]
          assert.ok(tx.legacyOpeningBody)
        }
        if (sql === 'ALTER TABLE public.first_open_executions ENABLE ALWAYS TRIGGER platform_legacy_web_opening_fence') {
          assert.ok(tx.legacyOpeningBody)
          tx.legacyOpeningTrigger = true
        }
        if (sql === 'COMMIT') {
          if (tx.businessTables) {
            const before = current.controlSim.businessTables
            assert.deepEqual(controlHistoryReadback(tx.businessTables, before), controlHistoryReadback(before),
              'CONTROL_HISTORY_UNEXPECTED_CHANGE')
          }
          if (mutatedReleaseDdl) all.controlReleaseDdlMutationOutcome = 'committed'
          tx.writes++
          current.controlSim = tx
          readers = readers.then(save)
          await readers
          return { command: 'COMMIT' }
        }
        let submittedSql = sql
        if (current.releaseDdlMutation && sql.startsWith('CREATE TABLE deployment_release.releases (')) {
          const [original, replacement] = current.releaseDdlMutation
          assert.equal(sql.split(original).length, 2, 'expected exactly one original constraint fragment')
          submittedSql = sql.replace(original, replacement)
          assert.notEqual(submittedSql, sql, 'fixture did not change the submitted DDL')
          mutatedReleaseDdl = true
          all.controlReleaseDdlMutationOutcome = 'submitted'
        }
        modelControlReleaseAndGrants(tx, submittedSql, current.fault)
        if (tx.webAdministrationGrants) {
          const executionSql = current.omitAdminStatusGrant && submittedSql.includes('$admin_acl$')
            ? submittedSql.replace(/deployment_profile_key, status, features, limits,\s+template_configuration, updated_at\)/,
              'deployment_profile_key, features, limits, template_configuration, updated_at)') : submittedSql
          applyWebGrants(tx.webAdministrationGrants, executionSql, role)
          const guard = readWebGuard(executionSql, tx.webAdministrationGuard)
          if (guard) tx.webAdministrationGuard = guard
          if (executionSql.includes('$validate_entitlements$') && !validEntitlementHistory(tx)) {
            throw Object.assign(new Error('PLATFORM_ENTITLEMENT_SCOPE_DRIFT'), { code: '23514' })
          }
        }
        if (sql.startsWith('REVOKE SELECT ON TABLE public.payment_records FROM ')) {
          assert.equal(readOnly, false)
          const [,, grantee] = /^REVOKE (SELECT) ON TABLE public\.payment_records FROM "(\w+)" RESTRICT$/.exec(sql)
          const revoked = row => row.grantee === grantee && row.grantor === role && row.privilege === 'SELECT'
          tx.paymentAcl.table = tx.paymentAcl.table.filter(row => !revoked(row))
          tx.paymentAcl.columns = tx.paymentAcl.columns.filter(row => !revoked(row))
        }
        const tableSelect = /^GRANT SELECT ON TABLE (.+) TO "(\w+)"$/.exec(sql)
        if (tableSelect?.[1].split(', ').some(name => name.replaceAll('"', '') === 'public.payment_records')) {
          tx.paymentAcl.table.push({ privilege: 'SELECT', grantee: tableSelect[2], grantor: role, grantable: false })
        }
        for (const grant of sql.matchAll(/GRANT ((?:SELECT|INSERT|UPDATE) \([\w",\s]+\)(?:,\s*(?:SELECT|INSERT|UPDATE) \([\w",\s]+\))*)\s+ON (?:TABLE )?public\.payment_records TO "?(\w+)"?/g)) {
          const [, privileges, grantee] = grant
          if (!tx.paymentAcl || current.suppressSignedEventGrant && privileges.includes('stripe_original_event_sha256')) continue
          for (const [, privilege, names] of privileges.matchAll(/(SELECT|INSERT|UPDATE) \(([^)]+)\)/g)) {
            for (const column of names.split(',').map(name => name.trim().replaceAll('"', ''))) {
              if (!tx.paymentAcl.columns.some(row => row.grantee === grantee && row.column === column && row.privilege === privilege)) {
                tx.paymentAcl.columns.push({ column, privilege, grantee, grantor: role, grantable: false })
              }
            }
          }
        }
        if (tx.businessTables) {
          const billingMigration = /(?:^|\n)\s*(?:DO \$platform_stripe\$|ALTER TABLE public\.payment_records\s+ADD COLUMN IF NOT EXISTS stripe_)/.test(submittedSql)
          const execute = text => {
            if (billingMigration) {
              tx.billingSql ??= []
              const digest = migrationChecksum(text)
              assert.ok(!tx.billingSql.includes(digest), 'CONTROL_HISTORY_MIGRATION_REPLAY')
              tx.billingSql.push(digest)
            }
            try { applyControlHistorySql(tx.businessTables, text) } catch (error) {
              current.controlHistorySqlError = error.message
              throw error
            }
          }
          if (billingMigration) execute(submittedSql)
          if (billingMigration && current.controlMigrationFault) {
            mutatedHistory = true
            execute(current.controlMigrationFault === 'REPLAY' ? submittedSql : current.controlMigrationFault)
          }
        }
        if (sql.includes('DROP INDEX IF EXISTS public.subscription_purchase_orders_subscription_unique')) {
          if (!/CREATE UNIQUE INDEX subscription_purchase_orders_subscription_unique\s+ON public\.subscription_purchase_orders \(subscription_id\)\s+WHERE order_type = 'new_subscription'/.test(sql) ||
              !/CREATE FUNCTION public\.require_stripe_billing_write/.test(sql)) throw Error('OFFLINE_CONTROL_STRIPE_INDEX_DDL')
          tx.stripeIndex = 'partial'
          tx.stripeWebAcl = /GRANT INSERT \(stripe_subscription_snapshot\) ON public\.payment_records TO techlong_platform_web_acceptance_v1/.test(sql)
          tx.stripeWebhookAcl = /GRANT SELECT \(stripe_subscription_snapshot, stripe_period_start, stripe_period_end\),\s+UPDATE \(stripe_period_start, stripe_period_end\) ON public\.payment_records TO techlong_sandbox_first_purchase_webhook/.test(sql)
        }
        if (sql.includes('ADD COLUMN IF NOT EXISTS stripe_settlement_confirmation')) {
          tx.stripeConfirmationAcl = /GRANT SELECT \(stripe_settlement_confirmation\), UPDATE \(stripe_settlement_confirmation\)\s+ON public\.payment_records TO techlong_sandbox_first_purchase_webhook/.test(sql)
        }
        if (sql.includes('ADD COLUMN IF NOT EXISTS stripe_review_reason')) {
          tx.stripeOriginalEventAcl = /GRANT SELECT \(event_type\) ON public\.payment_webhook_events TO techlong_sandbox_first_purchase_webhook/.test(sql)
          tx.stripeReviewAcl = /GRANT SELECT \(stripe_review_reason\), UPDATE \(stripe_review_reason\)\s+ON public\.payment_records TO techlong_sandbox_first_purchase_webhook/.test(sql)
        }
        if (sql.includes('ADD COLUMN IF NOT EXISTS stripe_original_event_sha256')) {
          assert.match(sql, /CHECK \(stripe_original_event_sha256 ~ '\^\[0-9a-f\]\{64\}\$'\)/)
          tx.stripeSignedEventAcl = /GRANT SELECT \(stripe_original_event_sha256\), UPDATE \(stripe_original_event_sha256\)\s+ON public\.payment_records TO techlong_sandbox_first_purchase_webhook/.test(sql)
          tx.stripeSignedPurchaseExecute = /CREATE FUNCTION public\.complete_portable_stripe_purchase[\s\S]+SECURITY INVOKER[\s\S]+REVOKE ALL ON FUNCTION public\.complete_portable_stripe_purchase[^;]+FROM PUBLIC;[\s\S]+GRANT EXECUTE ON FUNCTION public\.complete_portable_stripe_purchase[^;]+TO techlong_sandbox_first_purchase_webhook;/.test(sql)
        }
        if (sql.startsWith('insert into deployment_release.releases(')) {
          assert.equal(role, 'techlongadmin')
          assert.ok(tx.releaseDirectory?.tables.releases, 'OFFLINE_CONTROL_RELEASE_TABLE_MISSING')
          assert.ok(tx.roles.some(actor => actor.name === 'deployment_release_owner' && !actor.login))
          const [id, product, component, version, document] = args
          const record = JSON.parse(document)
          assert.deepEqual([record.id, record.productId, record.component, record.version, record.status],
            [id, product, component, version, 'ecr_verified'])
          tx.releases ??= []
          if (tx.releases.some(row => row.id === id || row.productId === product && row.component === component && row.version === version)) {
            return { rows: [] }
          }
          tx.releases.push(record)
          tx.releaseWrites = (tx.releaseWrites ?? 0) + 1
          return { rows: [{ result: record }] }
        }
        if (/^CREATE TABLE users\s*\(/m.test(sql)) {
          tx.webAdministrationGrants = []
          tx.paymentAcl = { owner: role, table: [], columns: [] }
          tx.stripeIndex = /CREATE UNIQUE INDEX subscription_purchase_orders_subscription_unique\s+ON subscription_purchase_orders \(subscription_id\)\s+WHERE order_type = 'new_subscription'/.test(sql) ? 'partial' : 'all'
          tx.tables = modelControlBaselineTables(sql, explicitPath)
          const seed = sql.match(/^INSERT INTO deployment_environments \([\s\S]*?\) VALUES \(([\s\S]*?)^\);/m)
          assert.ok(seed, 'the original baseline includes the historical environment row')
          const [id, key, , kind, , account, region, cellKey, tenantDomain, , status] =
            [...seed[1].matchAll(/'([^']*)'/g)].map(match => match[1])
          tx.environments = [{ id, key, kind, account, region, cellKey, tenantDomain, status, applyEnabled: 0, platformDomain: null }]
        }
        if (sql.startsWith("UPDATE public.deployment_environments SET status = 'inactive'")) {
          const row = tx.environments.find(row => row.id === args[0])
          if (!row) return { rowCount: 0 }
          row.status = 'inactive'
          return { rowCount: 1 }
        }
        if (sql.startsWith('UPDATE public.deployment_environments\n      SET policy')) {
          const row = tx.environments.find(row => row.id === args[0])
          if (!row) return { rowCount: 0 }
          row.platformDomain = args[1]
          return { rowCount: 1 }
        }
        if (sql.includes("SET policy = jsonb_set(policy::jsonb, '{firstOpenEnvironment}'")) {
          const row = tx.environments.find(row => row.id === args[0] && row.status === 'active')
          if (!row) return { rowCount: 0 }
          tx.opening ??= {}
          tx.opening[row.id] = JSON.parse(args[1])
          return { rowCount: 1 }
        }
        if (sql.startsWith('INSERT INTO public.deployment_environment_bindings')) {
          assert.ok(tx.opening?.[args[0]])
          tx.cellBinding = { workerRoleArn: args[1], cloudFormationRoleArn: args[2], parameters: JSON.parse(args[3]), status: 'active' }
          return { rowCount: 1 }
        }
        if (sql.startsWith('INSERT INTO public.deployment_environments')) {
          const [id, key, account, region, cellKey, tenantDomain, platformDomain, , seedId] = args
          assert.ok(tx.environments.some(row => row.id === seedId && row.status === 'inactive'))
          assert.ok(!tx.environments.some(row => row.key === key || row.id === id))
          tx.environments.push({ id, key, kind: 'aws_production', account, region, cellKey, tenantDomain, platformDomain,
            status: 'active', applyEnabled: 0 })
          return { rowCount: 1 }
        }
        if (sql.startsWith('INSERT INTO public.schema_migrations SELECT')) tx.ledger = args[0].map((filename, index) =>
          ({ filename, checksum: args[1][index] }))
        if (sql.startsWith('INSERT INTO public.schema_migrations(filename, checksum, applied_at) VALUES')) {
          assert.ok(!tx.ledger.some(row => row.filename === args[0]))
          tx.ledger.push({ filename: args[0], checksum: args[1] })
          tx.ledger.sort((a, b) => a.filename.localeCompare(b.filename))
        }
        if (sql.startsWith('CREATE TABLE public.deployment_first_open_resource_bindings')) tx.resourceMigration = true
        if (sql.startsWith('CREATE FUNCTION public.persist_first_open_resource_binding')) tx.resourceBindingRoutine = true
        if (sql.includes('CREATE TRIGGER first_open_execution_approval_snapshot_immutable')) tx.approvalSnapshot = true
        if (sql.includes('CREATE TABLE public.deployment_tenant_payment_bindings')) tx.tenantPaymentBindings = true
        if (sql.includes('CREATE FUNCTION public.register_tenant_payment_authorization')) {
          tx.tenantPaymentAuthorization = ['$register$', '$current$'].map(delimiter => migrationChecksum(sql.split(delimiter)[1]))
        }
        if (sql.includes('CREATE TABLE public.deployment_tenant_retirements')) tx.tenantRetirements = true
        if (sql.includes('CREATE TABLE public.deployment_failed_tenant_retirements')) {
          tx.failedTenantRetirementGuard = migrationChecksum(sql.split('$failed_tenant_guard$')[1])
        }
        if (sql.includes('CREATE FUNCTION public.reopen_first_open_payment_approval')) tx.paymentRecovery = true
        if (sql.includes('CREATE FUNCTION public.guard_first_open_tenant_namespace')) {
          assert.match(sql, /CREATE TRIGGER first_open_tenant_namespace_guard\s+BEFORE INSERT OR UPDATE OF environment_id, cell_key, generation, secret_name, runtime_secret_ref/)
          assert.match(sql, /NEW\.secret_name \|\| '\/g' \|\| NEW\.generation::text \|\| '-'/)
          tx.tenantNamespaceGuard = migrationChecksum(sql.split('$tenant_namespace$')[1])
        }
        if (sql.startsWith('CREATE ROLE techlong_platform_first_purchase_definer')) {
          assert.ok(!tx.purchase?.owner)
          tx.purchase = { owner: 'techlong_platform_first_purchase_definer', routines: {} }
        }
        if (sql.startsWith('CREATE SCHEMA platform_first_purchase')) tx.purchase.schema = true
        if (sql.startsWith('CREATE TABLE platform_first_purchase.order_scope ')) {
          tx.purchase.table = true
          tx.purchase.recoveryColumn = sql.includes('checkout_request_sha256 text')
          if (tx.purchase.recoveryColumn) assert.match(sql, /CONSTRAINT order_scope_checkout_request_sha256_check/)
        }
        if (sql.startsWith('ALTER TABLE platform_first_purchase.order_scope ')) {
          assert.ok(tx.purchase.table && !tx.purchase.recoveryColumn)
          assert.match(sql, /ADD COLUMN checkout_request_sha256 text/)
          assert.match(sql, /CONSTRAINT order_scope_checkout_request_sha256_check/)
          tx.purchase.recoveryColumn = true
        }
        if (sql.startsWith('CREATE OR REPLACE FUNCTION platform_first_purchase.')) {
          const name = sql.match(/^CREATE OR REPLACE FUNCTION ([a-z_.]+)\(/)[1]
          assert.ok(tx.purchase.routines[name])
          tx.purchase.routines[name].source = sql.split('$purchase$')[1]
        }
        if (sql.startsWith('CREATE FUNCTION platform_first_purchase.')) {
          const name = sql.slice('CREATE FUNCTION '.length).split('(')[0]
          tx.purchase.routines[name] = { source: sql.split('$purchase$')[1], definer: sql.includes('SECURITY DEFINER'),
            config: sql.includes('SET search_path TO pg_catalog, public, pg_temp') ? ['search_path=pg_catalog, public, pg_temp'] : [] }
        }
        if (sql.includes('REVOKE ALL ON FUNCTION platform_first_purchase.')) {
          const name = sql.match(/REVOKE ALL ON FUNCTION (platform_first_purchase\.[a-z_]+)\(/)?.[1]
          const role = sql.match(/GRANT EXECUTE ON FUNCTION platform_first_purchase\.[a-z_]+\([^)]*\) TO (\w+)/)?.[1]
          assert.ok(name && role)
          Object.assign(tx.purchase.routines[name], { revoked: true, role })
        }
        if (sql.startsWith('ALTER ROLE') && sql.includes('PASSWORD')) {
          assert.match(sql, /SCRAM-SHA-256\$4096:/)
          assert.doesNotMatch(sql, /synthetic-fixture-only-password/)
          const actor = tx.roles.find(candidate => candidate.name === sql.split('"')[1])
          assert.ok(actor, 'OFFLINE_CONTROL_ALTER_ROLE_MISSING')
          actor.login = true
        }
        if (sql.startsWith('INSERT INTO public.users')) tx.user = { id: args[0], email: args[1] }
        if (sql.startsWith('INSERT INTO public.workspaces') && sql.includes("'Deployment acceptance'")) {
          tx.acceptanceWorkspace = { id: args[0], owner: args[1] }
        }
        if (sql.startsWith('INSERT INTO public.workspace_members') && sql.includes("'owner'")) {
          tx.acceptanceMember = { workspaceId: args[1], user: args[2] }
        }
        if (sql.startsWith('INSERT INTO public.payment_records') && sql.includes("'manual'")) {
          const [id, workspaceId, amount, currency, user] = args
          tx.acceptancePayment = { id, workspaceId, amount, currency, user, method: 'manual' }
        }
        if (sql.startsWith('INSERT INTO public.subscription_purchase_orders')) {
          const [id, workspaceId,,,, paymentId, amount, currency, user] = args
          const explicitManual = /provider\s*,\s*status\)\s*VALUES\([\s\S]+,'manual','draft'\)/.test(sql)
          tx.acceptanceOrder = { id, workspaceId, paymentId, amount, currency, user,
            status: 'draft', provider: explicitManual ? 'manual' : 'stripe' }
          tx.orderWrites = (tx.orderWrites ?? 0) + 1
          tx.record = { workspaceId: args[1], orderId: args[0], orderStatus: 'draft', paymentRecordId: args[5],
            paymentStatus: 'pending', amount: args[6], currency: args[7] }
        }
        if (sql.startsWith('INSERT INTO public.auth_sessions')) {
          const [id, user, tokenHash, expiresAt, issuedAt, previousExpiry] = args
          assert.equal(expiresAt - issuedAt, 4 * 60 * 60_000)
          assert.match(tokenHash, /^[a-f0-9]{64}$/)
          if (!binding.managed) assert.equal(tokenHash, sha256(acceptanceToken))
          assert.ok(!tx.session || (tx.session.expiresAt === previousExpiry && tx.session.tokenHash !== tokenHash))
          tx.session = { id, user, tokenHash, expiresAt, issuedAt }
          return { rows: [{ id }] }
        }
        return {}
      },
      async end() { readers = readers.then(save); await readers },
    }
  }
  return { request, fetch, readDatabase, connectControl, now, acceptanceToken, sessionCookie,
    sleep: async ms => {
      if (operation === 'foundation-init' || operation === 'foundation-import' || acceptanceRecovery) { current.clock = now() + ms; await save(); return }
      if (operation === 'deploy' && current.webRollout) { current.clock = now() + ms; await save(); return }
      if (operation === 'deploy' && current.webTargetUnhealthy) throw Error('OFFLINE_OPERATOR_INTERRUPTED_BEFORE_WEB_READY')
      if ([250, 500].includes(ms) && Object.values(current.installEvidenceFaults ?? {}).some(f => f.changeReadError === 'AWS_REQUEST_UNCONFIRMED')) return
      throw Error('UNEXPECTED_OFFLINE_POLL')
    } }
}
function validEntitlementHistory(tx) {
  const history = tx.businessTables ?? {}
  return (history.workspace_product_entitlements ?? []).every(row =>
    entitlementScopeValid(row, history.subscriptions ?? [], history.app_instances ?? []));
}

function modelControlReleaseAndGrants(tx, sql, fault) {
  const modelTables = tx.modelTables ??= []
  const present = name => modelTables.includes(name.includes('.') ? name : 'public.' + name)
  const add = name => { if (!modelTables.includes(name)) modelTables.push(name) }
  const unquote = value => value.replaceAll('"', '')
  if (fault === 'p0-control-release-missing' && /CREATE SCHEMA deployment_release|CREATE TABLE deployment_release/.test(sql)) return
  if (/CREATE SCHEMA deployment_release AUTHORIZATION deployment_release_owner/.test(sql)) {
    assert.equal(tx.releaseDirectory, undefined)
    tx.releaseDirectory = { owner: 'deployment_release_owner',
      noPublic: sql.includes('REVOKE ALL ON SCHEMA deployment_release FROM PUBLIC'), tables: {} }
  }
  if (tx.releaseDirectory && sql.startsWith('REVOKE ALL ON ALL TABLES IN SCHEMA deployment_release FROM PUBLIC')) {
    tx.releaseDirectory.noPublicTables = true
  }
  const events = sql.matchAll(/(?:^|[;\n])[ \t]*(?:CREATE ROLE ([\w"]+)|CREATE TABLE ([\w".]+)\s*\(|GRANT ([\s\S]+?)\s+TO\s+([^;\n]+))/g)
  for (const [, role, table, grant, grantees] of events) {
    if (role) {
      const name = unquote(role)
      if (fault === 'p0-control-role-order' && name === 'techlong_saas_first_open_writer') continue
      assert.ok(!tx.roles.some(row => row.name === name), 'OFFLINE_CONTROL_ROLE_EXISTS')
      const fixed = { techlong_saas_control_migrator: '17734', techlong_platform_web_acceptance_v1: '17808',
        techlong_sandbox_first_purchase_webhook: '17809' }[name]
      tx.roles.push({ name, login: false, oid: fixed ?? String(17900 + tx.roles.length) })
    }
    if (table) add(unquote(table).includes('.') ? unquote(table) : 'public.' + unquote(table))
    if (!grant) continue
    for (const raw of grantees.split(/\s+WITH\s+/i)[0].split(',')) {
      const name = unquote(raw.trim())
      if (!['SESSION_USER', 'PUBLIC', 'techlongadmin'].includes(name) && !tx.roles.some(row => row.name === name)) {
        throw Error('OFFLINE_CONTROL_GRANT_ROLE_MISSING')
      }
    }
    const schemaGrant = /\s+ON\s+SCHEMA\s+(.+)$/.exec(grant)?.[1]
    if (schemaGrant && !schemaGrant.split(',').every(raw => {
      const name = unquote(raw.trim())
      return name === 'public' || name === 'deployment_release' && tx.releaseDirectory ||
        name === 'platform_first_purchase' && tx.purchase?.schema
    })) throw Error('OFFLINE_CONTROL_GRANT_SCHEMA_MISSING')
    const relationList = /\s+ON\s+(?:TABLE\s+)?((?:public\.|deployment_release\.)[\s\S]+)$/.exec(grant)?.[1]
    if (relationList && !relationList.split(',').every(raw => present(unquote(raw.trim())))) {
      throw Error('OFFLINE_CONTROL_GRANT_RELATION_MISSING')
    }
    if (relationList && grantees.includes('techlong_saas_first_open_writer')) {
      const cols = /SELECT \(([^)]+)\)/.exec(grant)?.[1]?.split(/,\s*/) ?? []
      const missing = fault === 'p0-control-writer-column' ? 'approved_scope' :
        /^p0-control-writer-column:([a-z_][a-z0-9_]*)$/.exec(fault ?? '')?.[1]
      const allowed = relationList === 'public.first_open_executions' ? cols.filter(name => name !== missing) : cols
      const read = tx.writerSelect ??= {}
      read[relationList] = [...new Set([...(read[relationList] ?? []), ...allowed])].sort()
      if (relationList === 'public.first_open_executions' && /^INSERT\s+ON|^UPDATE\s+ON|^DELETE\s+ON/.test(grant)) {
        tx.writerExecutionTableWrite = true
      }
    }
  }
  if (sql.includes('CREATE TABLE deployment_release.releases (')) {
    assert.ok(tx.releaseDirectory, 'OFFLINE_CONTROL_RELEASE_SCHEMA_MISSING')
    const declaredConstraints = []
    const observedConstraints = pg16ReleaseConstraints()
    // Keep quoted values, operators and grouping intact. Only discard whitespace between tokens.
    const tokens = value => value.match(/'(?:''|[^'])*'|\w+|->>|::|>=|<=|<>|!=|\S/g)?.join(' ')
    const checkExpressions = new Map(pg16ReleaseConstraints({ expression: 'source' })
      .filter(row => row.kind === 'c').map(({ relation, name, definition }) => [`${relation}:${name}`, tokens(definition)]))
    for (const [, relation, body] of sql.matchAll(/CREATE TABLE deployment_release\.(\w+) \(([\s\S]*?)\n\);/g)) {
      const columns = []
      const declare = (name, kind) => declaredConstraints.push(`${relation}:${name}:${kind}`)
      for (const entry of body.split(/,\n(?=  \w)/)) {
        const item = entry.trim()
        const field = /^(\w+) (text|jsonb|bigint|integer|timestamptz)\b([\s\S]*)$/u.exec(item)
        if (!field) {
          const unique = /^UNIQUE \(([^)]+)\)$/.exec(item)
          assert.ok(unique, 'OFFLINE_CONTROL_RELEASE_DDL_SHAPE')
          declare(relation + '_' + unique[1].replaceAll(', ', '_') + '_key', 'u')
          continue
        }
        const [, name, type, tail] = field
        const rawDefault = /DEFAULT (.*?)(?: CHECK|$)/.exec(tail)?.[1] ?? null
        const initial = rawDefault?.startsWith("'") ? rawDefault + '::' + type : rawDefault
        columns.push({ relation, name, type: type === 'timestamptz' ? 'timestamp with time zone' : type,
          owner: tx.releaseDirectory.owner, required: /PRIMARY KEY|NOT NULL/.test(tail), identity: '', generated: '',
          initial, rls: false })
        if (tail.includes('PRIMARY KEY')) declare(relation + '_pkey', 'p')
        if (/\bCHECK\s*\(/.test(tail)) {
          const explicit = /\bCONSTRAINT (\w+) CHECK\b/.exec(tail)?.[1]
          if (['document', 'binding'].includes(name)) assert.ok(explicit, 'OFFLINE_CONTROL_RELEASE_CHECK_MUST_BE_NAMED')
          const constraint = explicit ?? `${relation}_${name}_check`
          const expression = /\bCHECK\s*(\([\s\S]*\))$/.exec(tail)?.[1]
          if (!expression || tokens(expression) !== checkExpressions.get(`${relation}:${constraint}`)) {
            throw Error('OFFLINE_CONTROL_RELEASE_CHECK_EXPRESSION')
          }
          declare(constraint, 'c')
        }
        if (/REFERENCES deployment_release\.\w+\(\w+\)/.test(tail)) declare(relation + '_' + name + '_fkey', 'f')
      }
      tx.releaseDirectory.tables[relation] = { columns, constraints: observedConstraints.filter(row => row.relation === relation) }
    }
    if (sql.includes('ADD CONSTRAINT active_request_fk')) declaredConstraints.push('instance_state:active_request_fk:f')
    assert.deepEqual(declaredConstraints.sort(), observedConstraints.map(({ relation, name, kind }) => `${relation}:${name}:${kind}`).sort())
  }
  if (/CREATE TRIGGER (?:instance_release_retirement_fence|failed_tenant_release_fence)/.test(sql) &&
    !present('deployment_release.instance_state')) throw Error('OFFLINE_CONTROL_RELEASE_TABLE_MISSING')
}

export function modelControlBaselineTables(sql, explicitSearchPath) {
  // The default creation namespace is PostgreSQL's first explicit search-path entry.
  const [schema] = explicitSearchPath
  if (schema === 'pg_catalog') throw new Error('OFFLINE_CONTROL_SYSTEM_CATALOG_CREATE_REJECTED')
  return [...sql.matchAll(/^CREATE TABLE ([a-z][a-z0-9_]*)\s*\(/gm)].map(match => ({ name: match[1], schema }))
}
