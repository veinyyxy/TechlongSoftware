import assert from 'node:assert/strict'
import test from 'node:test'
import { hash } from '../ops/temporary-idle/environment-cfn.mjs'
import { createDeleteInventory } from '../ops/platform-hosting-deploy-v1/platform-delete-inventory.mjs'
import { FIRST_OPEN_SHARED_TENANT_BUCKET, FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER,
  renderFirstOpenSharedTenantMedia } from '../lib/deployments/execution/first-open-shared-media.mjs'

const scope = {
  partition: 'aws', account: '111111111111', region: 'ca-central-1', stackName: 'platform-sandbox', environment: 'platform-sandbox',
}
const otherRegion = 'us-east-1'
const stackArn = (name, uuid) => 'arn:aws:cloudformation:' + scope.region + ':' + scope.account + ':stack/' + name + '/' + uuid
const platformStackId = stackArn(scope.stackName, '11111111-1111-1111-1111-111111111111')
const realmStackId = stackArn('platform-mixed-storage', '22222222-2222-2222-2222-222222222222')
const readOnly = /^(describe|get|list)-/
const empty = {
  'list-clusters': { clusterArns: [] }, 'list-task-definitions': { taskDefinitionArns: [] },
  'describe-load-balancers': { LoadBalancers: [] }, 'describe-target-groups': { TargetGroups: [] },
  'describe-trust-stores': { TrustStores: [] }, 'list-certificates': { CertificateSummaryList: [] },
  'list-functions': { Functions: [] }, 'list-event-source-mappings': { EventSourceMappings: [] }, 'list-rules': { Rules: [] },
  'list-event-buses': { EventBuses: [] }, 'describe-db-instances': { DBInstances: [] }, 'describe-db-clusters': { DBClusters: [] },
  'describe-db-snapshots': { DBSnapshots: [] }, 'describe-db-instance-automated-backups': { DBInstanceAutomatedBackups: [] },
  'describe-db-cluster-snapshots': { DBClusterSnapshots: [] }, 'describe-db-parameter-groups': { DBParameterGroups: [] },
  'describe-db-subnet-groups': { DBSubnetGroups: [] }, 'describe-repositories': { repositories: [] }, 'list-tables': { TableNames: [] },
  'list-backups': { BackupSummaries: [] }, 'describe-log-groups': { logGroups: [] }, 'list-secrets': { SecretList: [] },
  'list-keys': { Keys: [] }, 'list-schedule-groups': { ScheduleGroups: [] }, 'describe-vpcs': { Vpcs: [] },
  'describe-subnets': { Subnets: [] }, 'describe-route-tables': { RouteTables: [] }, 'describe-security-groups': { SecurityGroups: [] },
  'describe-security-group-rules': { SecurityGroupRules: [] }, 'describe-vpc-endpoints': { VpcEndpoints: [] },
  'describe-nat-gateways': { NatGateways: [] }, 'describe-addresses': { Addresses: [] },
  'describe-vpc-peering-connections': { VpcPeeringConnections: [] }, 'describe-network-interfaces': { NetworkInterfaces: [] },
  'list-backup-vaults': { BackupVaultList: [] }, 'list-buckets': { Buckets: [] },
  'list-hosted-zones': { HostedZones: [], IsTruncated: false }, 'list-domains': { Domains: [] },
  'list-distributions': { DistributionList: { Quantity: 0, IsTruncated: false } },
  'list-origin-access-controls': { OriginAccessControlList: { Quantity: 0, IsTruncated: false } },
  'list-roles': { Roles: [], IsTruncated: false }, 'list-policies': { Policies: [], IsTruncated: false },
  'list-open-id-connect-providers': { OpenIDConnectProviderList: [] },
}
const database = {
  DBInstanceIdentifier: 'control-rds', DbiResourceId: 'db-CONTROL11111111111111',
  DBInstanceArn: 'arn:aws:rds:' + scope.region + ':' + scope.account + ':db:control-rds',
  Endpoint: { Address: 'control-rds.fixture.ca-central-1.rds.amazonaws.com', Port: 5432 },
  DBInstanceStatus: 'available', EngineVersion: '16.14', DeletionProtection: true,
}
const snapshotArn = (region, name) => 'arn:aws:rds:' + region + ':' + scope.account + ':snapshot:' + name
const snapshot = (region, name, fields = {}) => ({
  DBSnapshotIdentifier: name, DBSnapshotArn: snapshotArn(region, name), SnapshotType: 'manual', Status: 'available',
  SnapshotCreateTime: '2026-12-01T20:13:00Z', DBInstanceIdentifier: database.DBInstanceIdentifier, ...fields,
})
const initialTemplate = {
  Resources: {
    SharedDb: { Type: 'AWS::RDS::DBInstance', DeletionPolicy: 'Retain', Properties: { DBSubnetGroupName: { Ref: 'PrivateDbGroup' } } },
    PrivateDbGroup: { Type: 'AWS::RDS::DBSubnetGroup', DeletionPolicy: 'Retain' },
  },
  Outputs: { DbId: { Value: { Ref: 'SharedDb' } } },
}
const templateAfterDetach = { Resources: { PrivateDbGroup: { Type: 'AWS::RDS::DBSubnetGroup', DeletionPolicy: 'Delete' } }, Outputs: {} }

function environment({ templates = new Map([[platformStackId, initialTemplate]]), phases, settings = {}, custom = () => undefined } = {}) {
  const requests = []
  const stackName = id => id.split('/')[1]
  const label = id => ({ StackId: id, StackName: stackName(id), StackStatus: 'CREATE_COMPLETE', Outputs: [] })
  const row = (logicalId, resource) => ({ LogicalResourceId: logicalId, ResourceType: resource.Type, ResourceStatus: 'CREATE_COMPLETE',
    PhysicalResourceId: { SharedDb: database.DBInstanceIdentifier, PrivateDbGroup: 'private-subnet-group',
      RemoveLog: '/platform/retire', RetainLog: '/common/keep',
      FirstOpenSharedTenantFiles: FIRST_OPEN_SHARED_TENANT_BUCKET,
      FirstOpenSharedTenantMediaOrigin: 'EOTHERSAMPLE01', FirstOpenSharedTenantMediaDistribution: 'EDISTSAMPLE01',
       FirstOpenSharedTenantMediaViewer: 'arn:aws:cloudfront::' + scope.account + ':function/' + FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER,
     }[logicalId] ?? logicalId,
  })
  const request = async (service, operation, input, region) => {
    assert.match(operation, readOnly)
    requests.push({ service, operation, input, region })
    const additional = custom({ service, operation, input, region })
    if (additional !== undefined) return additional
    if (operation === 'describe-regions') return { Regions: [scope.region, otherRegion].map(RegionName => ({ RegionName })) }
    if (operation === 'describe-stacks') {
      if (templates.has(input.StackName)) return { Stacks: [label(input.StackName)] }
      throw Object.assign(Error('test stack absent'), { providerCode: 'ValidationError',
        providerDetail: 'Stack with id ' + input.StackName + ' does not exist' })
    }
    if (operation === 'list-stacks') return { StackSummaries: region === scope.region ? [...templates.keys()].map(label) : [] }
    if (operation === 'get-template') return { TemplateBody: templates.get(input.StackName) }
    if (operation === 'list-stack-resources') {
      return { StackResourceSummaries: Object.entries(templates.get(input.StackName).Resources).map(([id, value]) => row(id, value)) }
    }
    if (service === 'cloudfront' && operation === 'list-functions') return { FunctionList: { Quantity: 0 } }
    if (phases?.database && operation === 'describe-db-instances') {
      return { DBInstances: region === scope.region ? [database] : [] }
    }
    assert.ok(Object.hasOwn(empty, operation), service + ':' + operation)
    return structuredClone(empty[operation])
  }
  const deletion = { platformStackId, ...settings }
  if (phases) deletion.databases = [{
    dbiResourceId: database.DbiResourceId, instanceIdentifier: database.DBInstanceIdentifier, host: database.Endpoint.Address,
    evidenceSha256: 'e'.repeat(64), databases: [{ name: 'techlong_control', owner: 'platform' },
      { name: 'tenant_a_db', owner: 'tenant' }], snapshotDisposition: 'retain', finalSnapshotIdentifier: 'platform-final',
    deleteAutomatedBackups: true,
  }]
  return { ...createDeleteInventory({ config: { deletion }, scope, request }), requests, templates }
}

test('native inventory binds retained RDS, original/final stack, and a source-linked cross-region copy', async () => {
  const phases = { database: true, final: false }
  const source = snapshot(scope.region, 'platform-origin', { DbiResourceId: database.DbiResourceId })
  const copy = snapshot(otherRegion, 'platform-copy', { SourceDBSnapshotIdentifier: source.DBSnapshotArn })
  const final = snapshot(scope.region, 'platform-final', { DbiResourceId: database.DbiResourceId })
  const fixture = environment({ phases,
    custom: ({ operation, region }) => operation === 'describe-db-snapshots' ? {
      DBSnapshots: phases.final ? region === scope.region ? [final] : [] : region === scope.region ? [source] : [copy],
    } : undefined,
  })
  const initial = await fixture.inventory()
  assert.equal(initial.coverage.complete, true, JSON.stringify(initial.blockers))
  const byKind = kind => initial.objects.find(item => item.kind === kind)
  const detach = byKind('stack-change')
  const stack = byKind('stack')
  const instance = byKind('rds-instance')
  const subnetGroup = byKind('rds-subnet-group')
  const expectedFinal = initial.objects.find(item => item.physicalId === 'platform-final')
  assert.deepEqual(detach.data.retainLogicalIds, ['SharedDb'])
  assert.deepEqual(detach.data.deletePolicyLogicalIds, ['PrivateDbGroup'])
  assert.equal(detach.data.targetTemplateSha256, hash(templateAfterDetach))
  assert.deepEqual(instance.after, [detach.id])
  assert.ok(stack.after.includes(instance.id))
  assert.equal(subnetGroup.data.deletionPolicy, 'Delete')
  assert.equal(expectedFinal.data.prospective, true)
  assert.deepEqual(initial.dataImpact.databases[0].lastRecoverableCopy, { disposition: 'retain', candidates: [expectedFinal.id] })
  assert.ok(initial.objects.some(row => row.region === otherRegion && row.data.sourceDatabaseResourceId === database.DbiResourceId))
  assert.deepEqual((await fixture.inventory({ previousObjects: initial.objects })).objects, initial.objects)
  for (const status of ['ACTIVE', 'INACTIVE', 'DELETE_IN_PROGRESS']) {
    assert.ok(fixture.requests.some(row => row.operation === 'list-task-definitions' && row.input.status === status))
  }

  fixture.templates.set(platformStackId, templateAfterDetach)
  const partial = await fixture.inventory({ previousObjects: initial.objects })
  assert.equal(partial.coverage.complete, true, JSON.stringify(partial.blockers))
  assert.ok(!partial.objects.some(item => item.id === detach.id))
  assert.equal(partial.objects.find(item => item.id === instance.id).data.dbiResourceId, database.DbiResourceId)
  assert.deepEqual(partial.objects.find(item => item.id === stack.id).data, stack.data)

  fixture.templates.clear()
  phases.database = false
  phases.final = true
  const terminal = await fixture.inventory({ previousObjects: initial.objects })
  assert.equal(terminal.coverage.complete, true, JSON.stringify(terminal.blockers))
  assert.equal(terminal.objects.length, 1)
  assert.deepEqual(terminal.objects[0].data, expectedFinal.data)
  assert.equal(terminal.objects[0].observation.status, 'available')
})

test('explicit registrar and legacy RDS exclusions do not weaken unrelated discovery', async () => {
  const legacy = { kind: 'rds-cluster', region: scope.region, physicalId: scope.stackName + '-legacy-db',
    evidenceSha256: hash('prior evidence') }
  const anotherCluster = scope.stackName + '-another-db'
  const make = (ownsLegacy = false) => environment({
    templates: new Map([[platformStackId, { Resources: ownsLegacy ? { LegacyDb: { Type: 'AWS::RDS::DBCluster' } } : {} }]]),
    settings: { exclusions: { registeredDomains: true, rds: [legacy] } },
    custom: ({ operation, region }) => {
      if (operation === 'list-stack-resources' && ownsLegacy) return { StackResourceSummaries: [{ LogicalResourceId: 'LegacyDb',
        ResourceType: 'AWS::RDS::DBCluster', PhysicalResourceId: legacy.physicalId, ResourceStatus: 'CREATE_COMPLETE' }] }
      if (operation === 'describe-db-clusters') return { DBClusters: region === scope.region
        ? [{ DBClusterIdentifier: legacy.physicalId }, { DBClusterIdentifier: anotherCluster }] : [] }
    },
  })
  const fixture = make()
  const result = await fixture.inventory()
  assert.ok(!fixture.requests.some(row => row.service === 'route53domains'))
  assert.ok(fixture.requests.some(row => row.service === 'route53' && row.operation === 'list-hosted-zones'))
  assert.deepEqual(result.coverage.exclusions.rds, [legacy])
  assert.ok(!result.blockers.some(row => row.id.endsWith('/' + legacy.physicalId)))
  assert.ok(result.blockers.some(row => row.id.endsWith('/' + anotherCluster)))
  assert.ok(result.objects.every(row => row.physicalId !== legacy.physicalId))
  await assert.rejects(fixture.inventory({ previousObjects: [legacy] }), /EXCLUDED_RESOURCE_IN_DELETE_SCOPE/)

  const linked = await make(true).inventory()
  assert.ok(linked.blockers.some(row => row.code === 'EXCLUDED_RESOURCE_INCLUDED_IN_STACK_DELETION'))
})

test('reviewed holds preserve exact identities while leaving unrelated discoveries and missing proof blocked', async () => {
  const roleName = scope.stackName + '-shared-role'
  const role = { RoleName: roleName, Arn: `arn:aws:iam::${scope.account}:role/${roleName}`, RoleId: 'AROA11111111111111111' }
  const evidenceSha256 = hash('archived exact identity')
  const item = { kind: 'iam-role', region: otherRegion, physicalId: roleName, evidenceSha256,
    identitySha256: hash({ kind: 'iam-role', physicalId: roleName, data: { roleArn: role.Arn, roleId: role.RoleId } }) }
  const unresolved = { id: 'historic:consumer-binding', evidenceSha256 }
  const fixture = environment({ templates: new Map([[platformStackId, { Resources: {} }]]),
    settings: { exclusions: { reviewed: [item] }, unresolvedReviews: [unresolved] },
    custom: ({ operation }) => operation === 'list-roles' ? { IsTruncated: false,
      Roles: [role, { ...role, RoleName: roleName + '-other' }] } : undefined })
  const result = await fixture.inventory()
  assert.ok(result.objects.every(row => row.physicalId !== roleName))
  assert.ok(!result.blockers.some(row => row.id.endsWith('/' + roleName)))
  assert.ok(result.blockers.some(row => row.id.endsWith('/' + roleName + '-other')))
  assert.ok(result.blockers.some(row => row.id === unresolved.id && row.code === 'REVIEWED_DISPOSITION_EVIDENCE_REQUIRED'))
  role.RoleId = 'AROA22222222222222222'
  assert.ok((await fixture.inventory()).blockers.some(row => row.code === 'REVIEWED_RETAINED_IDENTITY_CHANGED'))
  await assert.rejects(fixture.inventory({ previousObjects: [item] }), /EXCLUDED_RESOURCE_IN_DELETE_SCOPE/)
})

test('a reviewed held stack still blocks its owning stack and a live export it consumes', async () => {
  const held = { kind: 'stack', region: scope.region, physicalId: realmStackId, evidenceSha256: hash('reviewed hold') }
  const exportName = 'platform-held-dependency'
  const root = { Resources: { RootLog: { Type: 'AWS::Logs::LogGroup' } },
    Outputs: { Name: { Value: 'sample', Export: { Name: exportName } } } }
  let nested = false
  const label = StackId => ({ StackId, StackName: StackId.split('/')[1], StackStatus: 'UPDATE_COMPLETE' })
  const fixture = environment({ templates: new Map([[platformStackId, root]]), settings: { exclusions: { reviewed: [held] } },
    custom: ({ operation, region }) => {
      if (operation === 'describe-stacks') return { Stacks: [{ ...label(platformStackId),
        Outputs: [{ OutputKey: 'Name', ExportName: exportName }] }] }
      if (operation === 'list-stacks') return { StackSummaries: region === scope.region ? [label(platformStackId),
        { ...label(realmStackId), ...(nested && { ParentId: platformStackId, RootId: platformStackId }) }] : [] }
      if (operation === 'list-imports') return { Imports: [realmStackId] }
    },
  })
  const importResult = await fixture.inventory()
  assert.ok(importResult.blockers.some(row => row.code === 'EXTERNAL_STACK_IMPORTER'))
  assert.ok(importResult.objects.every(row => row.physicalId !== held.physicalId))
  nested = true
  assert.ok((await fixture.inventory()).blockers.some(row => row.code === 'EXCLUDED_RESOURCE_INCLUDED_IN_STACK_DELETION'))
})

test('a reviewed stack claim uses its exact members and waits for the named predecessor stack', async () => {
  const root = { Resources: { RootLog: { Type: 'AWS::Logs::LogGroup' } } }
  const original = { Resources: { RemoveLog: { Type: 'AWS::Logs::LogGroup' } } }
  const templates = new Map([[platformStackId, root], [realmStackId, original]])
  const fixture = environment({ templates, settings: { stacks: [{ stackId: realmStackId, mode: 'exclusive',
    evidenceSha256: hash('exact archive'), reviewedOriginalSha256: hash(original),
    reviewedMembers: { RemoveLog: { type: 'AWS::Logs::LogGroup', physicalId: '/platform/retire' } },
    afterStacks: [platformStackId] }] } })
  const result = await fixture.inventory()
  assert.equal(result.coverage.complete, true, JSON.stringify(result.blockers))
  assert.deepEqual(result.objects.find(row => row.physicalId === realmStackId).after,
    [result.objects.find(row => row.physicalId === platformStackId).id])
  templates.set(realmStackId, { Resources: { ...original.Resources, SurpriseLog: { Type: 'AWS::Logs::LogGroup' } } })
  const drift = await fixture.inventory()
  assert.ok(drift.blockers.some(row => row.code === 'REVIEWED_STACK_BASELINE_CHANGED'))
  assert.ok(drift.objects.every(row => row.physicalId !== 'SurpriseLog'))
})

test('mixed stack removes only pinned logical members and shared S3 admits exact versions', async () => {
  const original = { Resources: { RemoveLog: { Type: 'AWS::Logs::LogGroup' }, RetainLog: { Type: 'AWS::Logs::LogGroup' } } }
  const name = 'fixture-shared-bucket'
  const createdAt = '2026-01-01T00:00:00Z'
  const row = { Key: 'platform-owned-object', VersionId: 'reviewed-version', ETag: '"0123"', Size: 4,
    IsLatest: true, LastModified: '2026-02-01T00:00:00Z' }
  const physicalId = name + '/' + row.Key + '#' + row.VersionId
  const selected = { bucket: name, key: row.Key, versionId: row.VersionId, bucketRegion: otherRegion, etag: row.ETag,
    size: row.Size, lastModified: row.LastModified, deleteMarker: false }
  const asset = {
    kind: 'bucket-object', region: otherRegion, physicalId, ownership: 'shared-association', action: 'detach', consumers: [],
    evidenceSha256: 'a'.repeat(64), identitySha256: hash({ kind: 'bucket-object', physicalId, data: selected }),
  }
  const fixture = environment({
    templates: new Map([[platformStackId, { Resources: {} }], [realmStackId, original]]),
    settings: { stacks: [{ stackId: realmStackId, mode: 'mixed', logicalIds: ['RemoveLog'], evidenceSha256: 'b'.repeat(64) }],
      containers: [{ kind: 'bucket', region: otherRegion, physicalId: name,
        identitySha256: hash({ kind: 'bucket', physicalId: name, data: { bucket: name, createdAt } }) }], assets: [asset] },
    custom: ({ operation }) => ({
      'list-buckets': { Buckets: [{ Name: name, CreationDate: createdAt }] },
      'get-bucket-location': {}, 'get-object-lock-configuration': { ObjectLockConfiguration: { ObjectLockEnabled: 'Disabled' } },
      'list-object-versions': { IsTruncated: false, Versions: [row, { ...row, Key: 'another-customer', VersionId: 'another-version' }] },
      'list-objects-v2': { IsTruncated: false }, 'list-multipart-uploads': { IsTruncated: false },
    })[operation],
  })
  const result = await fixture.inventory()
  assert.equal(result.coverage.complete, true, JSON.stringify(result.blockers))
  const mixed = result.objects.find(item => item.physicalId === realmStackId)
  assert.deepEqual(mixed.data.removeLogicalIds, ['RemoveLog'])
  assert.equal(mixed.data.targetTemplateSha256, hash({ Resources: { RetainLog: original.Resources.RetainLog } }))
  assert.ok(!result.objects.some(item => item.physicalId === '/common/keep' || item.kind === 'bucket' ||
    item.physicalId.includes('another-customer')))
  assert.equal(result.objects.find(item => item.physicalId === physicalId).action, 'detach')
  row.ETag = '"different"'
  const changed = await fixture.inventory({ previousObjects: result.objects })
  assert.equal(changed.coverage.complete, false)
  assert.ok(changed.blockers.some(item => item.code === 'REVIEWED_ASSET_PHYSICAL_IDENTITY_CHANGED'))
})

test('output-only mixed Cell unlinks exact platform exports before the platform stage and preserves the cluster', async () => {
  const platformExport = 'fixture-platform-arn'
  const externalExport = 'outside-a-different-platform'
  const original = { Resources: { CellCluster: { Type: 'AWS::ECS::Cluster' } },
    Outputs: { One: { Value: { 'Fn::ImportValue': platformExport } }, Two: { Value: { 'Fn::ImportValue': platformExport } },
      ClusterName: { Value: { Ref: 'CellCluster' } }, External: { Value: { 'Fn::ImportValue': externalExport } } } }
  const target = { ...original, Outputs: { ClusterName: original.Outputs.ClusterName, External: original.Outputs.External } }
  const root = { Resources: { RootLog: { Type: 'AWS::Logs::LogGroup' } },
    Outputs: { Published: { Value: 'test', Export: { Name: platformExport } } } }
  const templates = new Map([[platformStackId, root], [realmStackId, original]])
  const settings = { stacks: [{ stackId: realmStackId, mode: 'mixed', logicalIds: [], evidenceSha256: 'b'.repeat(64),
    detachImports: { sourceStackId: platformStackId, templateSha256: hash(original), outputs: { One: platformExport, Two: platformExport } } }] }
  const cellName = realmStackId.split('/')[1]
  let thirdParty = false
  const fixture = environment({ templates, settings, custom: ({ operation, input }) => {
    if (operation === 'describe-stacks') {
      const stack = templates.get(input.StackName)
      if (!stack) return undefined
      return { Stacks: [{ StackId: input.StackName, StackName: input.StackName.split('/')[1], StackStatus: 'UPDATE_COMPLETE',
        Outputs: Object.entries(stack.Outputs).map(([OutputKey, output]) =>
          ({ OutputKey, ...(output.Export && { ExportName: output.Export.Name }) })) }] }
    }
    if (operation === 'list-imports') {
      assert.equal(input.ExportName, platformExport)
      return { Imports: [
        ...(templates.get(realmStackId) === original ? [cellName] : []), ...(thirdParty ? ['external-stack'] : []),
      ] }
    }
  } })
  const first = await fixture.inventory()
  assert.equal(first.coverage.complete, true, JSON.stringify(first.blockers))
  const mixed = first.objects.find(item => item.physicalId === realmStackId)
  const exporter = first.objects.find(item => item.physicalId === platformStackId)
  assert.deepEqual(mixed.data.removeLogicalIds, [])
  assert.deepEqual(mixed.data.removeOutputNames, ['One', 'Two'])
  assert.equal(mixed.data.targetTemplateSha256, hash(target))
  assert.deepEqual(exporter.after, [mixed.id])
  assert.ok(!first.objects.some(item => item.kind === 'ecs-cluster'))

  thirdParty = true
  assert.ok((await fixture.inventory()).blockers.some(item => item.code === 'EXTERNAL_STACK_IMPORTER'))
  thirdParty = false
  templates.set(realmStackId, { ...original, Outputs: { ...original.Outputs, Drift: { Value: 'unreviewed' } } })
  assert.ok((await fixture.inventory()).blockers.some(item => item.code === 'MIXED_STACK_PLATFORM_IMPORT_BINDING_CHANGED'))

  templates.set(realmStackId, target)
  const settled = await fixture.inventory({ previousObjects: first.objects })
  assert.equal(settled.coverage.complete, true, JSON.stringify(settled.blockers))
  assert.ok(!settled.objects.some(item => item.id === mixed.id))
})

test('exclusive Cell stack and bound ECS cluster retire before removing the platform export', async () => {
  const platformExport = 'fixture-platform-export'
  const cellName = realmStackId.split('/')[1]
  const clusterArn = `arn:aws:ecs:${scope.region}:${scope.account}:cluster/CellCluster`
  const root = { Resources: { RootLog: { Type: 'AWS::Logs::LogGroup' } },
    Outputs: { Published: { Value: 'test', Export: { Name: platformExport } } } }
  const cell = { Resources: { CellCluster: { Type: 'AWS::ECS::Cluster' } },
    Outputs: { Platform: { Value: { 'Fn::ImportValue': platformExport } } } }
  const fixture = environment({
    templates: new Map([[platformStackId, root], [realmStackId, cell]]),
    settings: { stacks: [{ stackId: realmStackId, mode: 'exclusive', evidenceSha256: hash('reviewed Cell') }] },
    custom: ({ operation, input, region }) => {
      if (operation === 'describe-stacks' && input.StackName === platformStackId) return { Stacks: [{ StackId: platformStackId,
        StackName: scope.stackName, StackStatus: 'UPDATE_COMPLETE', Outputs: [{ OutputKey: 'Published', ExportName: platformExport }] }] }
      if (operation === 'list-imports') return { Imports: [cellName] }
      if (operation === 'list-clusters') return { clusterArns: region === scope.region ? [clusterArn] : [] }
      if (operation === 'list-services') return { serviceArns: [] }
      if (operation === 'list-tasks') return { taskArns: [] }
    },
  })
  const first = await fixture.inventory()
  assert.equal(first.coverage.complete, true, JSON.stringify(first.blockers))
  const retiredCell = first.objects.find(item => item.physicalId === realmStackId)
  const exporter = first.objects.find(item => item.physicalId === platformStackId)
  const cluster = first.objects.find(item => item.kind === 'ecs-cluster')
  assert.equal(retiredCell.action, 'delete')
  assert.equal(retiredCell.kind, 'stack')
  assert.equal(cluster.action, 'stack-member')
  assert.equal(cluster.data.clusterArn, clusterArn)
  assert.deepEqual(exporter.after, [cluster.id, retiredCell.id].sort())
  assert.deepEqual(cluster.after, [retiredCell.id])
  assert.ok(!first.objects.some(item => item.kind === 'stack-change' && item.physicalId === realmStackId))
})

test('platform tenant media includes each version, marker, upload and the dedicated bucket and CloudFront resources', async () => {
  const name = FIRST_OPEN_SHARED_TENANT_BUCKET
  const media = renderFirstOpenSharedTenantMedia()
  const createdAt = '2026-02-01T00:00:00Z'
  const domain = name + '.s3.' + scope.region + '.amazonaws.com'
  const functionArn = 'arn:aws:cloudfront::' + scope.account + ':function/' + FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER
  const row = { Key: 'tenants/app_a/products/photo.webp', VersionId: 'v1', ETag: '"a"', Size: 4, LastModified: createdAt }
  const marker = { Key: row.Key, VersionId: 'v2', IsLatest: true, LastModified: createdAt }
  const distribution = { Id: 'EDISTSAMPLE01', DomainName: 'dmedia.cloudfront.net',
    ARN: 'arn:aws:cloudfront::' + scope.account + ':distribution/EDISTSAMPLE01',
    Origins: { Items: [{ DomainName: domain, OriginAccessControlId: 'EOTHERSAMPLE01' }] },
    DefaultCacheBehavior: { FunctionAssociations: { Items: [{ FunctionARN: functionArn }] } } }
  const extra = { ...distribution, Id: 'EEXTERNAL01', ARN: 'arn:aws:cloudfront::' + scope.account + ':distribution/EEXTERNAL01' }
  let external = false
  const settings = { databases: [{ dbiResourceId: database.DbiResourceId, instanceIdentifier: database.DBInstanceIdentifier,
    host: database.Endpoint.Address, evidenceSha256: 'e'.repeat(64), databases: [{ name: 'techlong_control', owner: 'platform' }],
    snapshotDisposition: 'delete', deleteAutomatedBackups: true }] }
  const templates = new Map([[platformStackId, { Resources: { ...initialTemplate.Resources, ...media.resources } }]])
  const custom = ({ operation, service, input, region }) => {
    if (operation === 'describe-db-instances') return { DBInstances: region === scope.region ? [database] : [] }
    if (operation === 'list-buckets') return { Buckets: [{ Name: name, CreationDate: createdAt }] }
    if (operation === 'get-bucket-location') {
      assert.deepEqual(input, { Bucket: name, ExpectedBucketOwner: scope.account })
      return { LocationConstraint: scope.region }
    }
    if (operation === 'get-object-lock-configuration') return { ObjectLockConfiguration: { ObjectLockEnabled: 'Disabled' } }
    if (operation === 'list-object-versions') return { IsTruncated: false, Versions: [row], DeleteMarkers: [marker] }
    if (operation === 'list-objects-v2') return { IsTruncated: false }
    if (operation === 'list-multipart-uploads') return { IsTruncated: false, NextKeyMarker: '', NextUploadIdMarker: '',
      Uploads: [{ Key: 'tenants/app_b/pending', UploadId: 'upload-example', Initiated: createdAt }] }
    if (operation === 'list-distributions') return { DistributionList: { IsTruncated: false,
      Quantity: external ? 2 : 1, Items: external ? [distribution, extra] : [distribution] } }
    if (operation === 'list-origin-access-controls') return { OriginAccessControlList: { IsTruncated: false,
      Quantity: 1, Items: [{ Id: 'EOTHERSAMPLE01', Name: 'fixture-origin' }] } }
    if (service === 'cloudfront' && operation === 'list-functions') {
      assert.deepEqual(input, { Stage: 'DEVELOPMENT' })
      return { FunctionList: { Quantity: 1, Items: [{ Name: FIRST_OPEN_SHARED_TENANT_MEDIA_VIEWER,
        FunctionMetadata: { FunctionARN: functionArn, CreatedTime: createdAt } }] } }
    }
  }
  const fixture = environment({ templates, settings, custom })
  const result = await fixture.inventory()
  assert.equal(result.coverage.complete, true, JSON.stringify(result.blockers))
  const stack = result.objects.find(item => item.kind === 'stack')
  const change = result.objects.find(item => item.kind === 'stack-change')
  const bucket = result.objects.find(item => item.kind === 'bucket')
  assert.ok(change.data.deletePolicyLogicalIds.includes('FirstOpenSharedTenantFiles'))
  assert.equal(bucket.action, 'stack-member')
  assert.equal(bucket.data.bucketRegion, scope.region)
  const children = result.objects.filter(item => ['bucket-object', 'bucket-upload'].includes(item.kind))
  assert.deepEqual(children.map(item => [item.kind, item.data.versionId ?? item.data.uploadId]),
    [['bucket-object', 'v1'], ['bucket-object', 'v2'], ['bucket-upload', 'upload-example']])
  assert.ok(children.every(item => item.action === 'delete' && stack.after.includes(item.id)))
  assert.equal(children.find(item => item.data.versionId === 'v2').data.deleteMarker, true)
  assert.equal(result.objects.find(item => item.kind === 'distribution').data.distributionArn, distribution.ARN)
  assert.equal(result.objects.find(item => item.kind === 'origin-access-control').data.name, 'fixture-origin')
  const viewer = result.objects.find(item => item.kind === 'cloudfront-function')
  assert.equal(viewer.physicalId, functionArn)
  assert.equal(viewer.data.createdTime, createdAt)

  external = true
  const blocked = await fixture.inventory()
  assert.ok(blocked.blockers.some(item => item.id === bucket.id && item.code === 'EXTERNAL_DISTRIBUTION_USES_BUCKET'))
  assert.deepEqual(blocked.blockers.filter(item => item.code === 'EXTERNAL_DISTRIBUTION_USES_MEDIA_RESOURCE')
    .map(item => item.id.split('/')[1]), ['cloudfront-function', 'origin-access-control'])

  const shared = { kind: 'bucket', region: otherRegion, physicalId: name,
    identitySha256: hash({ kind: 'bucket', physicalId: name, data: { bucket: name, createdAt } }) }
  const sharedFixture = environment({ templates, settings: { ...settings, containers: [shared] }, custom })
  const sharedResult = await sharedFixture.inventory()
  assert.ok(sharedResult.blockers.some(item => item.id === bucket.id && item.code === 'SHARED_CONTAINER_INCLUDED_IN_STACK_DELETION'))
  assert.ok(!sharedResult.objects.some(item => ['bucket', 'bucket-object', 'bucket-upload'].includes(item.kind)))
})

test('missing or repeated provider pages never count as complete', async () => {
  const fixture = environment({
    custom: ({ operation, region }) => operation === 'list-keys' && region === otherRegion ? {} :
      operation === 'describe-repositories' && region === scope.region ? { repositories: [], nextToken: 'stuck' } :
        operation === 'list-origin-access-controls' ? { OriginAccessControlList: { Quantity: 1, IsTruncated: false } } : undefined,
  })
  const result = await fixture.inventory()
  assert.equal(result.coverage.complete, false)
  assert.ok(result.blockers.some(item => item.code === 'MISSING_INVENTORY_COLLECTION'))
  assert.ok(result.blockers.some(item => item.code === 'REPEATED_OR_EXCESSIVE_PAGE_CURSOR'))
  assert.ok(result.blockers.some(item => item.code === 'INVENTORY_COLLECTION_COUNT_MISMATCH'))
})

test('retained ECR repositories exclude all their images while exclusive ECR images remain eligible', async () => {
  const region = scope.region
  const createRepo = repositoryName => ({ repositoryName,
    repositoryArn: `arn:aws:ecr:${region}:${scope.account}:repository/${repositoryName}`,
    createdAt: '2026-12-01T20:13:00Z',
  })
  const web = createRepo('platform-sandbox-web')
  const tenant = createRepo('platform-sandbox-tenant')
  const retired = createRepo('platform-sandbox-retired')
  const kind = 'ecr-repository'
  const claim = data => ({ kind, region, physicalId: data.repositoryName,
    identitySha256: hash({ kind, physicalId: data.repositoryName, data }),
  })
  const imageDigest = 'sha256:' + 'a'.repeat(64)
  const repositories = [web, tenant, retired]
  const custom = ({ operation, input, region: actualRegion }) => {
    if (operation === 'describe-repositories') return { repositories: actualRegion === region ? repositories : [] }
    if (operation === 'list-images') {
      assert.equal(input.repositoryName, retired.repositoryName)
      return { imageIds: [{ imageDigest }] }
    }
  }
  const fixture = environment({ templates: new Map([[platformStackId, { Resources: {} }]]), custom,
    settings: { containers: [claim(web), claim(tenant)], assets: [{ ...claim(retired), ownership: 'exclusive',
      action: 'delete', consumers: [], evidenceSha256: 'e'.repeat(64), data: retired }] },
  })
  const result = await fixture.inventory()
  assert.equal(result.coverage.complete, true, JSON.stringify(result.blockers))
  const ecrObjects = result.objects.filter(item => [kind, 'ecr-image'].includes(item.kind))
  assert.deepEqual(ecrObjects.map(item => [item.kind, item.physicalId, item.action]), [
    ['ecr-image', retired.repositoryName + '@' + imageDigest, 'delete'],
    [kind, retired.repositoryName, 'delete'],
  ])
  const [image, repository] = ecrObjects
  assert.deepEqual(repository.after, [image.id])

  const retained = claim(web)
  const nested = stackArn('platform-sandbox-nested', '33333333-3333-3333-3333-333333333333')
  for (const inNestedStack of [false, true]) {
    const repoStackId = inNestedStack ? nested : platformStackId
    const protectedTemplate = { Resources: { ProtectedRepo: { Type: 'AWS::ECR::Repository' } } }
    const templates = new Map([[platformStackId, inNestedStack ? {
      Resources: { NestedRepoStack: { Type: 'AWS::CloudFormation::Stack' } },
    } : protectedTemplate]])
    if (inNestedStack) templates.set(nested, protectedTemplate)
    const label = id => ({ StackId: id, StackName: id.split('/')[1], StackStatus: 'CREATE_COMPLETE', Outputs: [],
      ...(id === nested && { ParentId: platformStackId, RootId: platformStackId }),
    })
    const stackFixture = environment({ templates, settings: { containers: [retained, claim(tenant)] },
      custom: request => {
        if (inNestedStack && request.operation === 'list-stacks' && request.region === region) {
          return { StackSummaries: [...templates.keys()].map(label) }
        }
        if (inNestedStack && request.operation === 'describe-stacks' && request.input.StackName === nested) {
          return { Stacks: [label(nested)] }
        }
        if (inNestedStack && request.operation === 'list-stack-resources' && request.input.StackName === platformStackId) {
          return { StackResourceSummaries: [{ LogicalResourceId: 'NestedRepoStack', ResourceType: 'AWS::CloudFormation::Stack',
            ResourceStatus: 'CREATE_COMPLETE', PhysicalResourceId: nested }] }
        }
        if (request.operation === 'list-stack-resources' && request.input.StackName === repoStackId) {
          return { StackResourceSummaries: [{ LogicalResourceId: 'ProtectedRepo', ResourceType: 'AWS::ECR::Repository',
            ResourceStatus: 'CREATE_COMPLETE', PhysicalResourceId: web.repositoryName }] }
        }
        if (request.operation === 'describe-repositories') return { repositories: request.region === region ? [web, tenant] : [] }
        return custom(request)
      },
    })
    const blocked = await stackFixture.inventory()
    assert.equal(blocked.coverage.complete, false)
    assert.ok(blocked.blockers.some(item => item.id === `${region}/${kind}/${web.repositoryName}` &&
      item.code === 'SHARED_CONTAINER_INCLUDED_IN_STACK_DELETION'), JSON.stringify(blocked.blockers))
    assert.ok(!blocked.objects.some(item => [kind, 'ecr-image'].includes(item.kind)))
    assert.ok(!stackFixture.requests.some(item => item.operation === 'list-images'))
  }
})

test('shared DynamoDB row scope comes from a strongly consistent owner-only projection', async () => {
  const physicalId = '/shared-registry/platform-sandbox'
  const data = { tableName: 'external-registry',
    tableArn: 'arn:aws:dynamodb:' + scope.region + ':' + scope.account + ':table/external-registry',
    tableId: 'fixture-table-birth-id', key: { entry: { S: 'platform-sandbox' } }, ownerAttribute: 'platformEnvironment',
    ownerValue: 'platform-sandbox',
  }
  const claim = { kind: 'ddb-record', region: scope.region, physicalId, ownership: 'shared-association',
    action: 'detach', consumers: [], evidenceSha256: 'a'.repeat(64), data,
    identitySha256: hash({ kind: 'ddb-record', physicalId, data }),
  }
  let owner = data.ownerValue
  const fixture = environment({ templates: new Map([[platformStackId, { Resources: {} }]]), settings: { assets: [claim] },
    custom({ operation, input }) {
      if (operation === 'describe-table') return {
        Table: { TableArn: data.tableArn, TableId: data.tableId, KeySchema: [{ AttributeName: 'entry', KeyType: 'HASH' }] },
      }
      if (operation === 'get-item') {
        assert.deepEqual(input, { TableName: data.tableName, Key: data.key, ConsistentRead: true,
          ProjectionExpression: '#ownership', ExpressionAttributeNames: { '#ownership': data.ownerAttribute } })
        return owner === null ? {} : { Item: { platformEnvironment: { S: owner } } }
      }
      return undefined
    },
  })
  const original = await fixture.inventory()
  assert.equal(original.coverage.complete, true, JSON.stringify(original.blockers))
  assert.equal(original.objects.find(item => item.kind === 'ddb-record').action, 'detach')
  owner = 'different-platform'
  const changed = await fixture.inventory({ previousObjects: original.objects })
  assert.ok(changed.blockers.some(item => item.code === 'DYNAMODB_RECORD_OWNER_CHANGED'))
  owner = null
  const after = await fixture.inventory({ previousObjects: original.objects })
  assert.equal(after.coverage.complete, true, JSON.stringify(after.blockers))
  assert.ok(!after.objects.some(item => item.kind === 'ddb-record'))
})

test('scoped inventory binds native backup reads to the approved instance across configured regions', async () => {
  const phases = { database: true }
  const copied = snapshot(otherRegion, 'platform-copy', { DbiResourceId: database.DbiResourceId })
  const autoBackupArn = `arn:aws:rds:${scope.region}:${scope.account}:auto-backup:ab-copy123`
  const recoveryArn = `arn:aws:backup:${scope.region}:${scope.account}:recovery-point:platform-copy`
  const fixture = environment({ phases, settings: { inventory: 'scoped', regions: [otherRegion] },
    custom({ operation, input, region }) {
      if (operation === 'describe-db-instances') {
        assert.deepEqual(input, { DBInstanceIdentifier: database.DBInstanceIdentifier })
        return { DBInstances: phases.database ? [database] : [] }
      }
      if (operation === 'describe-db-snapshots') {
        if (input.DBSnapshotIdentifier) {
          return { DBSnapshots: input.DBSnapshotIdentifier === copied.DBSnapshotIdentifier ? [copied] : [] }
        }
        assert.deepEqual(input, { DbiResourceId: database.DbiResourceId })
        return { DBSnapshots: region === otherRegion ? [copied] : [] }
      }
      if (operation === 'describe-db-instance-automated-backups') {
        assert.deepEqual(input, { DbiResourceId: database.DbiResourceId })
        return { DBInstanceAutomatedBackups: region === scope.region ? [{ DbiResourceId: database.DbiResourceId,
          DBInstanceIdentifier: database.DBInstanceIdentifier, DBInstanceAutomatedBackupsArn: autoBackupArn }] : [] }
      }
      if (operation === 'list-recovery-points-by-resource') {
        assert.deepEqual(input, { ResourceArn: database.DBInstanceArn })
        return { RecoveryPoints: region === scope.region ? [{ RecoveryPointArn: recoveryArn, BackupVaultName: 'fixture-vault' }] : [] }
      }
      if (operation === 'describe-recovery-point') {
        assert.deepEqual(input, { RecoveryPointArn: recoveryArn, BackupVaultName: 'fixture-vault' })
        return { RecoveryPointArn: recoveryArn, BackupVaultName: 'fixture-vault', ResourceArn: database.DBInstanceArn }
      }
      return undefined
    },
  })
  const start = await fixture.inventory()
  assert.equal(start.coverage.complete, true, JSON.stringify(start.blockers))
  assert.equal(start.coverage.mode, 'scoped')
  assert.deepEqual(start.coverage.regions, [scope.region, otherRegion])
  for (const id of [copied.DBSnapshotIdentifier, autoBackupArn, recoveryArn]) {
    assert.equal(start.objects.find(item => item.physicalId === id)?.data.sourceDatabaseResourceId, database.DbiResourceId)
  }
  assert.ok(!fixture.requests.some(item => ['describe-regions', 'list-stacks', 'list-repositories', 'list-domains'].includes(item.operation)))
  fixture.templates.clear()
  phases.database = false
  const after = await fixture.inventory({ previousObjects: start.objects })
  assert.ok(after.objects.some(item => item.physicalId === autoBackupArn))
  assert.equal(after.coverage.complete, true, JSON.stringify(after.blockers))
})

test('scoped retained repository stays untouched unless the approved stack would implicitly delete it', async () => {
  const kind = 'ecr-repository'
  const repositoryName = 'platform-retained'
  const region = scope.region
  const repositoryArn = `arn:aws:ecr:${region}:${scope.account}:repository/${repositoryName}`
  const repository = { repositoryName, repositoryArn, createdAt: '2026-12-01T00:00:00Z' }
  const retained = { kind, region, physicalId: repositoryName, action: 'retain', ownership: 'exclusive', consumers: [],
    evidenceSha256: hash('retained'), identitySha256: hash({ kind, physicalId: repositoryName, data: repository }) }
  const root = new Map([[platformStackId, { Resources: {} }]])
  const options = {
    settings: { inventory: 'scoped', assets: [retained] },
    custom({ operation, input }) {
      if (operation === 'describe-repositories') {
        assert.deepEqual(input, { registryId: scope.account, repositoryNames: [repositoryName] })
        return { repositories: [repository] }
      }
      if (operation === 'list-stack-resources' && root.get(platformStackId).Resources.Repo) {
        return { StackResourceSummaries: [{ LogicalResourceId: 'Repo', ResourceType: 'AWS::ECR::Repository',
          PhysicalResourceId: repositoryName, ResourceStatus: 'CREATE_COMPLETE' }] }
      }
      return undefined
    },
  }
  const fixture = environment({ ...options, templates: root })
  const plan = await fixture.inventory()
  assert.equal(plan.coverage.complete, true, JSON.stringify(plan.blockers))
  assert.equal(plan.objects.find(item => item.kind === kind)?.action, 'retain')
  assert.ok(!fixture.requests.some(item => item.operation === 'list-images'))
  root.set(platformStackId, { Resources: { Repo: { Type: 'AWS::ECR::Repository', Properties: { EmptyOnDelete: true } } } })
  const implicit = await fixture.inventory()
  assert.ok(implicit.blockers.some(item => item.code === 'RETAINED_RESOURCE_INCLUDED_IN_STACK_DELETION'))
})

test('scoped bucket orders verified policy guard before objects and bucket deletion', async () => {
  const physicalId = 'fixture-platform-owned-files'
  const createdAt = '2026-12-01T00:00:00Z'
  const region = 'us-east-1'
  const kind = 'bucket'
  const arn = `arn:aws:s3:::${physicalId}`
  const transportDeny = { Effect: 'Deny', Action: 's3:*', Principal: '*', Resource: [arn, arn + '/*'],
    Condition: { Bool: { 'aws:SecureTransport': 'false' } } }
  const deleteDeny = { Effect: 'Deny', Action: ['s3:DeleteObject', 's3:DeleteObjectVersion'], Principal: '*', Resource: arn + '/assets/*' }
  const bucket = { kind, physicalId, region, ownership: 'exclusive', action: 'delete', consumers: [],
    evidenceSha256: hash('owned bucket'), identitySha256: hash({ kind, physicalId, data: { bucket: physicalId, createdAt } }) }
  const denied = { Version: '2012-10-17', Statement: [transportDeny, deleteDeny] }
  let policy = denied
  const fixture = environment({ templates: new Map([[platformStackId, { Resources: {} }]]),
    settings: { inventory: 'scoped', regions: [region], assets: [bucket] },
    custom({ operation, input }) {
      if (operation === 'list-buckets') {
        assert.deepEqual(input, { Prefix: physicalId, MaxBuckets: 100 })
        return { Buckets: [{ Name: physicalId, CreationDate: createdAt }] }
      }
      const ownedBucket = { Bucket: physicalId, ExpectedBucketOwner: scope.account }
      if (operation === 'get-bucket-location') {
        assert.deepEqual(input, ownedBucket)
        return { LocationConstraint: null }
      }
      if (operation === 'get-bucket-policy') {
        assert.deepEqual(input, ownedBucket)
        return { Policy: JSON.stringify(policy) }
      }
      if (operation === 'get-object-lock-configuration') return { ObjectLockConfiguration: { ObjectLockEnabled: 'Disabled' } }
      if (operation === 'list-object-versions') return { IsTruncated: false, Versions: [], DeleteMarkers: [] }
      if (operation === 'list-objects-v2') return { IsTruncated: false,
        Contents: [{ Key: 'assets/file', ETag: 'item-etag', Size: 5, LastModified: createdAt }] }
      if (operation === 'list-multipart-uploads') return { IsTruncated: false, Uploads: [] }
      return undefined
    },
  })
  const planned = await fixture.inventory()
  assert.equal(planned.coverage.complete, true, JSON.stringify(planned.blockers))
  const guard = planned.objects.find(item => item.kind === 's3-delete-policy-guard')
  assert.equal(guard.data.policySha256, hash(denied))
  assert.ok(planned.objects.find(item => item.kind === 'bucket-object').after.includes(guard.id))
  assert.ok(planned.objects.find(item => item.kind === 'bucket').after.includes(guard.id))
  policy = { ...denied, Statement: [transportDeny] }
  assert.equal(guard.data.reducedPolicySha256, hash(policy))
  const after = await fixture.inventory({ previousObjects: planned.objects })
  assert.equal(after.coverage.complete, true, JSON.stringify(after.blockers))
  assert.ok(after.objects.every(item => item.id !== guard.id))
})
