import { createHash } from 'node:crypto'
import { hash, outputMap, references } from '../temporary-idle/environment-cfn.mjs'
import { planBucketDeleteGuard } from './platform-delete-assets.mjs'
import { managedInterfaceIdentity, matchesManagedInterfaceIdentity } from './platform-delete-prepared-network.mjs'

const digest = /^[a-f0-9]{64}$/
const regionPattern = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const globalRegion = 'us-east-1'
const reviewedRetainKinds = new Set(['stack', 'ddb-table', 'trust-store', 'bucket', 'cloudfront-function', 'dns-record',
  'distribution', 'hosted-zone', 'iam-role', 'iam-policy'])
const mutable = new Set(['delete', 'detach', 'remove-from-stack'])
const earlyWorkloads = new Set(['ecs-service', 'ecs-task-definition', 'listener-rule', 'target-group', 'dns-record'])
const armablePolicies = new Set(['AWS::RDS::DBSubnetGroup', 'AWS::RDS::DBParameterGroup', 'AWS::EC2::SecurityGroup',
  'AWS::EC2::Subnet', 'AWS::EC2::RouteTable', 'AWS::EC2::SubnetRouteTableAssociation', 'AWS::S3::Bucket'])
const resourceKinds = {
  'AWS::ECS::Service': 'ecs-service',
  'AWS::ECS::TaskDefinition': 'ecs-task-definition',
  'AWS::ECS::Cluster': 'ecs-cluster',
  'AWS::ElasticLoadBalancingV2::LoadBalancer': 'load-balancer',
  'AWS::ElasticLoadBalancingV2::TargetGroup': 'target-group',
  'AWS::ElasticLoadBalancingV2::Listener': 'listener',
  'AWS::ElasticLoadBalancingV2::ListenerRule': 'listener-rule',
  'AWS::ElasticLoadBalancingV2::TrustStore': 'trust-store',
  'AWS::Route53::RecordSet': 'dns-record',
  'AWS::Route53::HostedZone': 'hosted-zone',
  'AWS::CertificateManager::Certificate': 'certificate',
  'AWS::CloudFront::Distribution': 'distribution',
  'AWS::CloudFront::OriginAccessControl': 'origin-access-control',
  'AWS::CloudFront::Function': 'cloudfront-function',
  'AWS::Lambda::Function': 'lambda-function',
  'AWS::Lambda::Url': 'lambda-function-url',
  'AWS::Lambda::EventSourceMapping': 'event-source-mapping',
  'AWS::ApiGateway::Method': 'api-gateway-route',
  'AWS::ApiGatewayV2::Route': 'api-gateway-route',
  'AWS::Events::Rule': 'event-rule',
  'AWS::Scheduler::Schedule': 'schedule',
  'AWS::RDS::DBInstance': 'rds-instance',
  'AWS::RDS::DBCluster': 'rds-cluster',
  'AWS::RDS::DBParameterGroup': 'rds-parameter-group',
  'AWS::RDS::DBSubnetGroup': 'rds-subnet-group',
  'AWS::S3::Bucket': 'bucket',
  'AWS::ECR::Repository': 'ecr-repository',
  'AWS::DynamoDB::Table': 'ddb-table',
  'AWS::Logs::LogGroup': 'log-group',
  'AWS::EC2::VPC': 'vpc',
  'AWS::EC2::Subnet': 'subnet',
  'AWS::EC2::RouteTable': 'route-table',
  'AWS::EC2::Route': 'route',
  'AWS::EC2::SubnetRouteTableAssociation': 'route-association',
  'AWS::EC2::SecurityGroup': 'security-group',
  'AWS::EC2::SecurityGroupIngress': 'security-group-ingress',
  'AWS::EC2::SecurityGroupEgress': 'security-group-egress',
  'AWS::EC2::VPCEndpoint': 'vpc-endpoint',
  'AWS::EC2::NatGateway': 'nat-gateway',
  'AWS::EC2::EIP': 'eip',
  'AWS::EC2::VPCPeeringConnection': 'vpc-peering',
  'AWS::IAM::Role': 'iam-role',
  'AWS::IAM::ManagedPolicy': 'iam-policy',
  'AWS::SecretsManager::Secret': 'secret',
  'AWS::KMS::Key': 'kms-key',
}
const globalKinds = new Set(['bucket', 'hosted-zone', 'dns-record',
  'registered-domain', 'distribution', 'origin-access-control', 'cloudfront-function', 'iam-role', 'iam-policy', 'oidc-provider'])
const distributionDependencies = new Set(['bucket', 'origin-access-control', 'cloudfront-function'])
const key = ({ kind, region, physicalId }) => [region, kind, physicalId].join('/')
const sort = items => items.sort((a, b) => key(a).localeCompare(key(b)))
const compact = value => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))
const present = value => typeof value === 'string' && value.length > 0
const uniq = values => [...new Set(values)]

function check(ok, message) {
  if (!ok) throw Error(message)
}

function unknownCode(error) {
  const code = error?.providerCode ?? error?.message
  return /^[A-Za-z][A-Za-z0-9_.]{1,100}$/.test(code ?? '') ? code : 'INVENTORY_READ_UNCONFIRMED'
}

const at = (object, path) => path.split('.').reduce((value, part) => value?.[part], object)

async function pages(call, service, operation, input, collections, {
  output = 'NextToken', param = output, more, count, requireArray = false, region,
} = {}) {
  const fields = Array.isArray(collections) ? collections : [collections]
  const markers = Array.isArray(output) ? output : [output]
  const params = Array.isArray(param) ? param : [param]
  const rows = []
  const seen = new Set()
  let next = {}
  for (;;) {
    const result = await call(service, operation, { ...input, ...next }, region)
    check(result && typeof result === 'object' && !Array.isArray(result), 'INVALID_PAGE_RESPONSE')
    const page = fields.map(field => at(result, field))
    check(page.every(values => values === undefined || Array.isArray(values)) &&
      (!requireArray || page.some(Array.isArray)), 'MISSING_INVENTORY_COLLECTION')
    if (count !== undefined) {
      check(at(result, count) === page.reduce((total, items) => total + (items?.length ?? 0), 0),
        'INVENTORY_COLLECTION_COUNT_MISMATCH')
    }
    rows.push(...page.flatMap(values => values ?? []))
    next = compact(Object.fromEntries(markers.map((field, index) => {
      const cursor = at(result, field)
      const emptyS3FinalMarker = service === 's3api' && more === 'IsTruncated' && result.IsTruncated === false && cursor === ''
      return [params[index], emptyS3FinalMarker ? undefined : cursor]
    })))
    check(Object.values(next).every(present), 'INVALID_PAGE_CURSOR')
    if (more !== undefined) {
      const truncated = at(result, more)
      check(typeof truncated === 'boolean' && truncated === (Object.keys(next).length > 0), 'INCOMPLETE_INVENTORY_PAGE')
    }
    if (!Object.keys(next).length) return rows
    const cursor = hash(next)
    check(seen.size < 500 && !seen.has(cursor), 'REPEATED_OR_EXCESSIVE_PAGE_CURSOR')
    seen.add(cursor)
  }
}

const marker = { output: 'NextMarker', param: 'Marker' }
const lowerMarker = { output: 'nextToken' }
const stackIdPattern = /^arn:aws:cloudformation:([a-z0-9-]+):(\d{12}):stack\/([A-Za-z][A-Za-z0-9-]*)\/([a-fA-F0-9-]{36})$/
const regionOf = id => stackIdPattern.exec(id)?.[1]
const stackName = id => stackIdPattern.exec(id)?.[3]
const regionFor = (kind, region) => globalKinds.has(kind) ? globalRegion : region

function exactAbsent(error, id) {
  return error?.providerCode === 'ValidationError' &&
    [`Stack with id ${id} does not exist`, `Stack with id ${id} does not exist.`].includes(error.providerDetail)
}

function searchHints(settings, scope) {
  return uniq([scope.environment, scope.stackName, ...(settings.discoveryHints ?? [])])
    .filter(value => typeof value === 'string' && value.length >= 6)
    .map(value => value.toLowerCase())
}

function nameMatches(value, hints) {
  return present(value) && hints.some(hint => value.toLowerCase().includes(hint))
}

function tagValues(row) {
  const input = row.Tags ?? row.tags ?? row.TagList ?? []
  return Array.isArray(input) ? Object.fromEntries(input.map(tag => [tag.Key ?? tag.key, tag.Value ?? tag.value])) : input
}

function namedScan(kind, service, operation, field, identity, options = {}) {
  return { kind, service, operation, field, identity, ...options }
}

const regional = [
  namedScan('ecs-cluster', 'ecs', 'list-clusters', 'clusterArns', item => item, lowerMarker),
  namedScan('load-balancer', 'elbv2', 'describe-load-balancers', 'LoadBalancers', 'LoadBalancerArn', marker),
  namedScan('target-group', 'elbv2', 'describe-target-groups', 'TargetGroups', 'TargetGroupArn', marker),
  namedScan('trust-store', 'elbv2', 'describe-trust-stores', 'TrustStores', 'TrustStoreArn', marker),
  namedScan('certificate', 'acm', 'list-certificates', 'CertificateSummaryList', 'CertificateArn'),
  namedScan('lambda-function', 'lambda', 'list-functions', 'Functions', 'FunctionArn', marker),
  namedScan('event-source-mapping', 'lambda', 'list-event-source-mappings', 'EventSourceMappings', 'UUID', marker),
  namedScan('event-rule', 'events', 'list-rules', 'Rules', 'Arn'),
  namedScan('event-bus', 'events', 'list-event-buses', 'EventBuses', 'Arn'),
  namedScan('rds-instance', 'rds', 'describe-db-instances', 'DBInstances', 'DBInstanceIdentifier', { output: 'Marker' }),
  namedScan('rds-cluster', 'rds', 'describe-db-clusters', 'DBClusters', 'DBClusterIdentifier', { output: 'Marker' }),
  namedScan('rds-snapshot', 'rds', 'describe-db-snapshots', 'DBSnapshots', 'DBSnapshotIdentifier', { output: 'Marker' }),
  namedScan('rds-automated-backup', 'rds', 'describe-db-instance-automated-backups', 'DBInstanceAutomatedBackups',
    'DBInstanceAutomatedBackupsArn', { output: 'Marker' }),
  namedScan('rds-cluster-snapshot', 'rds', 'describe-db-cluster-snapshots', 'DBClusterSnapshots', 'DBClusterSnapshotIdentifier',
    { output: 'Marker' }),
  namedScan('rds-parameter-group', 'rds', 'describe-db-parameter-groups', 'DBParameterGroups', 'DBParameterGroupName',
    { output: 'Marker' }),
  namedScan('rds-subnet-group', 'rds', 'describe-db-subnet-groups', 'DBSubnetGroups', 'DBSubnetGroupName',
    { output: 'Marker' }),
  namedScan('ecr-repository', 'ecr', 'describe-repositories', 'repositories', 'repositoryName', lowerMarker),
  namedScan('ddb-table', 'dynamodb', 'list-tables', 'TableNames', item => item, { output: 'LastEvaluatedTableName', param: 'ExclusiveStartTableName' }),
  namedScan('ddb-backup', 'dynamodb', 'list-backups', 'BackupSummaries', 'BackupArn', {
    output: 'LastEvaluatedBackupArn', param: 'ExclusiveStartBackupArn',
  }),
  namedScan('log-group', 'logs', 'describe-log-groups', 'logGroups', 'logGroupName', lowerMarker),
  namedScan('secret', 'secretsmanager', 'list-secrets', 'SecretList', 'ARN', { input: { IncludePlannedDeletion: true } }),
  namedScan('kms-key', 'kms', 'list-keys', 'Keys', 'KeyArn', marker),
  namedScan('scheduler-group', 'scheduler', 'list-schedule-groups', 'ScheduleGroups', 'Arn'),
  namedScan('vpc', 'ec2', 'describe-vpcs', 'Vpcs', 'VpcId'),
  namedScan('subnet', 'ec2', 'describe-subnets', 'Subnets', 'SubnetId'),
  namedScan('route-table', 'ec2', 'describe-route-tables', 'RouteTables', 'RouteTableId'),
  namedScan('security-group', 'ec2', 'describe-security-groups', 'SecurityGroups', 'GroupId'),
  namedScan('security-group-rule', 'ec2', 'describe-security-group-rules', 'SecurityGroupRules', 'SecurityGroupRuleId'),
  namedScan('vpc-endpoint', 'ec2', 'describe-vpc-endpoints', 'VpcEndpoints', 'VpcEndpointId'),
  namedScan('nat-gateway', 'ec2', 'describe-nat-gateways', 'NatGateways', 'NatGatewayId'),
  namedScan('eip', 'ec2', 'describe-addresses', 'Addresses', 'AllocationId'),
  namedScan('vpc-peering', 'ec2', 'describe-vpc-peering-connections', 'VpcPeeringConnections', 'VpcPeeringConnectionId'),
  namedScan('network-interface', 'ec2', 'describe-network-interfaces', 'NetworkInterfaces', 'NetworkInterfaceId'),
  namedScan('backup-vault', 'backup', 'list-backup-vaults', 'BackupVaultList', 'BackupVaultArn'),
]

const global = [
  namedScan('bucket', 's3api', 'list-buckets', 'Buckets', 'Name', { output: 'ContinuationToken', input: { MaxBuckets: 1000 } }),
  namedScan('hosted-zone', 'route53', 'list-hosted-zones', 'HostedZones', 'Id', { ...marker, more: 'IsTruncated' }),
  namedScan('registered-domain', 'route53domains', 'list-domains', 'Domains', 'DomainName', { output: 'NextPageMarker', param: 'Marker' }),
  namedScan('distribution', 'cloudfront', 'list-distributions', 'DistributionList.Items', 'Id',
    { output: 'DistributionList.NextMarker', param: 'Marker', more: 'DistributionList.IsTruncated', requireArray: false }),
  namedScan('origin-access-control', 'cloudfront', 'list-origin-access-controls', 'OriginAccessControlList.Items', 'Id',
    { output: 'OriginAccessControlList.NextMarker', param: 'Marker', more: 'OriginAccessControlList.IsTruncated',
      count: 'OriginAccessControlList.Quantity', requireArray: false }),
  namedScan('cloudfront-function', 'cloudfront', 'list-functions', 'FunctionList.Items', 'Name',
    { output: 'FunctionList.NextMarker', param: 'Marker', count: 'FunctionList.Quantity', requireArray: false,
      input: { Stage: 'DEVELOPMENT' } }),
  namedScan('iam-role', 'iam', 'list-roles', 'Roles', 'RoleName', { output: 'Marker', more: 'IsTruncated' }),
  namedScan('iam-policy', 'iam', 'list-policies', 'Policies', 'Arn', { output: 'Marker', more: 'IsTruncated', input: { Scope: 'Local' } }),
  namedScan('oidc-provider', 'iam', 'list-open-id-connect-providers', 'OpenIDConnectProviderList', 'Arn'),
]

function rawIdentity(scan, item) {
  const id = typeof scan.identity === 'function' ? scan.identity(item) : item[scan.identity]
  return scan.kind === 'hosted-zone' ? id?.replace(/^\/hostedzone\//, '') : id
}

function nativeData(kind, row) {
  if (kind === 'ecs-cluster') return { clusterArn: row }
  if (kind === 'ecs-service') return { clusterArn: row.clusterArn, taskDefinitionArn: row.taskDefinition, serviceName: row.serviceName }
  if (kind === 'ecs-task') return { clusterArn: row.clusterArn, taskDefinitionArn: row.taskDefinitionArn, group: row.group }
  if (kind === 'listener-rule') return { listenerArn: row.listenerArn, conditionsSha256: hash(row.Conditions ?? []) }
  if (kind === 'event-rule') return { name: row.Name, eventBusName: row.EventBusName ?? 'default' }
  if (kind === 'event-source-mapping') return { uuid: row.UUID, functionArn: row.FunctionArn, eventSourceArn: row.EventSourceArn }
  if (kind === 'lambda-function') return { functionArn: row.FunctionArn, revisionId: row.RevisionId }
  if (kind === 'schedule') return { name: row.Name, groupName: row.GroupName, arn: row.Arn }
  if (kind === 'iam-role') return { roleArn: row.Arn, roleId: row.RoleId }
  if (kind === 'rds-instance') return { dbiResourceId: row.DbiResourceId, resourceArn: row.DBInstanceArn, host: row.Endpoint?.Address,
    port: row.Endpoint?.Port, engineVersion: row.EngineVersion, masterSecretArn: row.MasterUserSecret?.SecretArn,
    kmsKeyArn: row.KmsKeyId }
  if (kind === 'rds-snapshot') return { snapshotArn: row.DBSnapshotArn, dbiResourceId: row.DbiResourceId,
    dbInstanceIdentifier: row.DBInstanceIdentifier, snapshotType: row.SnapshotType, snapshotCreateTime: row.SnapshotCreateTime,
    sourceSnapshotArn: row.SourceDBSnapshotIdentifier }
  if (kind === 'rds-automated-backup') return { backupArn: row.DBInstanceAutomatedBackupsArn, dbiResourceId: row.DbiResourceId,
    dbInstanceIdentifier: row.DBInstanceIdentifier }
  if (kind === 'backup-recovery-point') return { backupVaultName: row.BackupVaultName, recoveryPointArn: row.RecoveryPointArn,
    resourceArn: row.ResourceArn, storageClass: row.StorageClass }
  if (kind === 'bucket-object' || kind === 'bucket-upload') return row
  if (kind === 'dns-record') return { zoneId: row.zoneId, resourceRecordSet: row.record }
  if (kind === 'secret') return { arn: row.ARN }
  if (kind === 'kms-key') return { keyArn: row.KeyArn, keyId: row.KeyId, keyManager: row.KeyManager }
  if (kind === 'bucket') return { bucket: row.Name, createdAt: row.CreationDate }
  if (kind === 'hosted-zone') return { zoneId: row.Id?.replace(/^\/hostedzone\//, ''),
    callerReference: row.CallerReference, name: row.Name, private: row.Config?.PrivateZone }
  if (kind === 'ecr-repository') return { repositoryArn: row.repositoryArn, repositoryName: row.repositoryName, createdAt: row.createdAt }
  if (kind === 'ecr-image') return { repositoryName: row.repositoryName, imageDigest: row.imageDigest }
  if (kind === 'ddb-table') return { tableArn: row.TableArn, tableName: row.TableName, tableId: row.TableId }
  if (kind === 'ddb-backup') return { backupArn: row.BackupArn, tableArn: row.TableArn, tableName: row.TableName,
    tableId: row.TableId }
  if (kind === 'ddb-record') return row
  if (kind === 'certificate') return { certificateArn: row.CertificateArn, domain: row.DomainName }
  if (kind === 'distribution') return { distributionId: row.Id, distributionArn: row.ARN, domain: row.DomainName }
  if (kind === 'origin-access-control') return { name: row.Name }
  if (kind === 'cloudfront-function') return { functionArn: row.FunctionMetadata?.FunctionARN,
    createdTime: row.FunctionMetadata?.CreatedTime }
  if (kind === 'network-interface') return { ownerId: row.OwnerId, requesterManaged: row.RequesterManaged, vpcId: row.VpcId }
  if (['security-group-rule', 'security-group-ingress', 'security-group-egress'].includes(kind)) {
    return { groupId: row.GroupId, ruleId: row.SecurityGroupRuleId, egress: row.IsEgress }
  }
  if (kind === 'route-association') return { routeTableId: row.RouteTableId, associationId: row.RouteTableAssociationId,
    subnetId: row.SubnetId, main: row.Main }
  if (kind === 'event-target') return { ruleName: row.ruleName, eventBusName: row.eventBusName, targetId: row.Id, arn: row.Arn }
  if (kind === 'load-balancer') return { loadBalancerArn: row.LoadBalancerArn, vpcId: row.VpcId, createdAt: row.CreatedTime }
  if (kind === 'rds-cluster-snapshot') return { snapshotArn: row.DBClusterSnapshotArn, dbClusterIdentifier: row.DBClusterIdentifier }
  return {}
}

function observation(kind, row) {
  if (kind === 'ecs-service') return { desiredCount: row.desiredCount, runningCount: row.runningCount, pendingCount: row.pendingCount }
  if (kind === 'listener-rule') return { actionsSha256: hash(row.Actions ?? []) }
  if (kind === 'event-rule') return { state: row.State }
  if (kind === 'event-source-mapping') return { state: row.State }
  if (kind === 'schedule') return { state: row.State }
  if (kind === 'iam-role') return { trustSha256: hash(row.AssumeRolePolicyDocument ?? null) }
  if (kind === 'rds-instance') return { deletionProtection: row.DeletionProtection, status: row.DBInstanceStatus }
  if (kind === 'secret') return { deletionDate: row.DeletedDate }
  if (kind === 'backup-recovery-point') return { status: row.Status }
  if (kind === 'network-interface') return { status: row.Status, groupIds: row.Groups?.map(group => group.GroupId) }
  if (kind === 'rds-automated-backup') return { status: row.Status, latestRestorableTime: row.RestoreWindow?.LatestTime }
  if (kind === 'rds-snapshot') return { status: row.Status }
  if (kind === 'ecs-task-definition') return { status: row.status }
  return {}
}

function identitySha256(kind, physicalId, row) {
  return hash({ kind, physicalId, data: compact(nativeData(kind, row)) })
}

// Scoped inventory keeps the same provider rows as discovery, but selects exact resources.
const exactCollections = {
  'load-balancer': ['LoadBalancerArns', 'LoadBalancerNotFound'],
  'target-group': ['TargetGroupArns', 'TargetGroupNotFound'],
  'trust-store': ['TrustStoreArns', 'TrustStoreNotFound'],
  'rds-instance': ['DBInstanceIdentifier', 'DBInstanceNotFound', 'DBInstanceNotFoundFault'],
  'rds-cluster': ['DBClusterIdentifier', 'DBClusterNotFound', 'DBClusterNotFoundFault'],
  'rds-snapshot': ['DBSnapshotIdentifier', 'DBSnapshotNotFound', 'DBSnapshotNotFoundFault'],
  'rds-cluster-snapshot': ['DBClusterSnapshotIdentifier', 'DBClusterSnapshotNotFound', 'DBClusterSnapshotNotFoundFault'],
  'rds-parameter-group': ['DBParameterGroupName', 'DBParameterGroupNotFound', 'DBParameterGroupNotFoundFault'],
  'rds-subnet-group': ['DBSubnetGroupName', 'DBSubnetGroupNotFound', 'DBSubnetGroupNotFoundFault'],
  'ecr-repository': ['repositoryNames', 'RepositoryNotFoundException'],
  'vpc': ['VpcIds', 'InvalidVpcID.NotFound'],
  'subnet': ['SubnetIds', 'InvalidSubnetID.NotFound'],
  'route-table': ['RouteTableIds', 'InvalidRouteTableID.NotFound'],
  'security-group': ['GroupIds', 'InvalidGroup.NotFound'],
  'security-group-rule': ['SecurityGroupRuleIds', 'InvalidSecurityGroupRuleId.NotFound'],
  'vpc-endpoint': ['VpcEndpointIds', 'InvalidVpcEndpointId.NotFound'],
  'nat-gateway': ['NatGatewayIds', 'NatGatewayNotFound'],
  'eip': ['AllocationIds', 'InvalidAllocationID.NotFound'],
  'vpc-peering': ['VpcPeeringConnectionIds', 'InvalidVpcPeeringConnectionID.NotFound'],
  'network-interface': ['NetworkInterfaceIds', 'InvalidNetworkInterfaceID.NotFound'],
}

const directReads = {
  bucket: ['s3api', 'list-buckets', 'Buckets', id => ({ Prefix: id }), 'Name'],
  'hosted-zone': ['route53', 'get-hosted-zone', 'HostedZone', id => ({ Id: id }), 'Id', 'NoSuchHostedZone'],
  certificate: ['acm', 'describe-certificate', 'Certificate', id => ({ CertificateArn: id }), 'CertificateArn', 'ResourceNotFoundException'],
  'iam-role': ['iam', 'get-role', 'Role', id => ({ RoleName: id.split('/').at(-1) }), 'RoleName', 'NoSuchEntity'],
  'iam-policy': ['iam', 'get-policy', 'Policy', id => ({ PolicyArn: id }), 'Arn', 'NoSuchEntity'],
  secret: ['secretsmanager', 'describe-secret', '', id => ({ SecretId: id }), 'ARN', 'ResourceNotFoundException'],
  'kms-key': ['kms', 'describe-key', 'KeyMetadata', id => ({ KeyId: id }), 'Arn', 'NotFoundException'],
  'ddb-table': ['dynamodb', 'describe-table', 'Table', id => ({ TableName: id }), 'TableName', 'ResourceNotFoundException'],
  'ddb-backup': ['dynamodb', 'describe-backup', 'BackupDescription', id => ({ BackupArn: id }), 'BackupDetails.BackupArn', 'BackupNotFoundException'],
  'log-group': ['logs', 'describe-log-groups', 'logGroups', id => ({ logGroupNamePrefix: id }), 'logGroupName'],
  'backup-vault': ['backup', 'describe-backup-vault', '', id => ({ BackupVaultName: id.split(':').at(-1) }), 'BackupVaultArn', 'ResourceNotFoundException'],
  'backup-recovery-point': ['backup', 'describe-recovery-point', '', (id, data) => ({ RecoveryPointArn: id,
    BackupVaultName: data.backupVaultName }), 'RecoveryPointArn', 'ResourceNotFoundException'],
  'origin-access-control': ['cloudfront', 'get-origin-access-control', 'OriginAccessControl', id => ({ Id: id }), 'Id', 'NoSuchOriginAccessControl'],
  'cloudfront-function': ['cloudfront', 'describe-function', 'FunctionSummary', id => ({ Name: id.split('/').at(-1),
    Stage: 'DEVELOPMENT' }), 'Name', 'NoSuchFunctionExists'],
  distribution: ['cloudfront', 'get-distribution', 'Distribution', id => ({ Id: id.split('/').at(-1) }), 'Id', 'NoSuchDistribution'],
  'lambda-function': ['lambda', 'get-function-configuration', '', id => ({ FunctionName: id }), 'FunctionArn', 'ResourceNotFoundException'],
  'event-source-mapping': ['lambda', 'get-event-source-mapping', '', id => ({ UUID: id }), 'UUID', 'ResourceNotFoundException'],
  'event-bus': ['events', 'describe-event-bus', '', id => ({ Name: id.split('/').at(-1) }), 'Arn', 'ResourceNotFoundException'],
  'event-rule': ['events', 'describe-rule', '', (id, data) => ({ Name: id.split('/').at(-1),
    EventBusName: data.eventBusName ?? (id.split('/').length === 3 ? id.split('/')[1] : 'default') }), 'Arn', 'ResourceNotFoundException'],
  schedule: ['scheduler', 'get-schedule', '', (id, data) => ({ Name: id.split('/').at(-1),
    GroupName: data.groupName ?? id.split('/').at(-2) ?? 'default' }), 'Arn', 'ResourceNotFoundException'],
  'scheduler-group': ['scheduler', 'get-schedule-group', '', id => ({ Name: id.split('/').at(-1) }), 'Arn', 'ResourceNotFoundException'],
  'oidc-provider': ['iam', 'get-open-id-connect-provider', '', id => ({ OpenIDConnectProviderArn: id }), '', 'NoSuchEntity'],
}

const directAliases = {
  'iam-role': 'Arn', 'lambda-function': 'FunctionName', 'event-rule': 'Name', schedule: 'Name',
  'scheduler-group': 'Name', 'cloudfront-function': 'FunctionMetadata.FunctionARN',
  'hosted-zone': 'Id', 'kms-key': 'KeyId', distribution: 'ARN',
}

function directImportOutput(output, exportName) {
  return present(exportName) && output?.Value?.['Fn::ImportValue'] === exportName &&
    Object.keys(output.Value).length === 1 && !Object.hasOwn(output, 'Export') && !Object.hasOwn(output, 'Condition')
}

function hasRemainingImport(value, removedExports) {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, child]) => key === 'Fn::ImportValue'
    ? typeof child !== 'string' || removedExports.has(child)
    : hasRemainingImport(child, removedExports))
}

export function reviewedImportRemoval(original, outputs) {
  check(Object.entries(outputs).every(([name, exportName]) => directImportOutput(original.Outputs?.[name], exportName)),
    'MIXED_STACK_IMPORT_OUTPUT_CHANGED')
  const target = structuredClone(original)
  for (const name of Object.keys(outputs)) delete target.Outputs[name]
  check(!hasRemainingImport(target, new Set(Object.values(outputs))), 'MIXED_STACK_RETAINED_IMPORT_UNCONFIRMED')
  return target
}

export function createDeleteInventory({ config, scope, request }) {
  check(typeof request === 'function' && scope?.partition === 'aws', 'INVENTORY_REQUEST_SCOPE_REQUIRED')
  const settings = config.deletion ?? {}
  const scoped = settings.inventory === 'scoped'
  check(settings.inventory === undefined || scoped, 'INVALID_DELETE_INVENTORY_MODE')
  check(!scoped || settings.materialScope === true || present(settings.platformStackId), 'SCOPED_DELETE_PLATFORM_STACK_ID_REQUIRED')
  const hints = scoped ? [] : searchHints(settings, scope)
  const stackClaims = new Map((settings.stacks ?? []).map(row => [row.stackId, row]))
  const assets = new Map((settings.assets ?? []).map(row => [key(row), row]))
  const containers = new Map((settings.containers ?? []).map(row => [key(row), row]))
  const exclusions = settings.exclusions ?? {}
  const excludedRds = new Map((exclusions.rds ?? []).map(row => [key(row), row]))
  const reviewedHolds = new Map((exclusions.reviewed ?? []).map(row => [key(row), row]))
  check(Object.keys(exclusions).every(name => ['registeredDomains', 'rds', 'reviewed'].includes(name)) &&
    (exclusions.registeredDomains === undefined || exclusions.registeredDomains === true) &&
    excludedRds.size === (exclusions.rds ?? []).length && [...excludedRds.values()].every(row =>
      ['rds-cluster', 'rds-instance', 'rds-cluster-snapshot', 'backup-recovery-point'].includes(row.kind) &&
      regionPattern.test(row.region) && present(row.physicalId) && digest.test(row.evidenceSha256 ?? '')),
  'INVALID_DELETE_EXCLUSIONS')
  const excludedStack = (id, region = regionOf(id)) => reviewedHolds.has(key({ kind: 'stack', physicalId: id, region }))
  check(reviewedHolds.size === (exclusions.reviewed ?? []).length && [...reviewedHolds.values()].every(row => {
    const arnAccount = /^arn:aws:[^:]+:[^:]*:(\d{12}):/.exec(row.physicalId)?.[1]
    return reviewedRetainKinds.has(row.kind) && regionPattern.test(row.region) && present(row.physicalId) &&
      (!arnAccount || arnAccount === scope.account) && digest.test(row.evidenceSha256 ?? '') &&
      (row.identitySha256 === undefined || digest.test(row.identitySha256)) &&
      (row.kind !== 'stack' || (row.identitySha256 === undefined && regionOf(row.physicalId) === row.region && arnAccount === scope.account &&
        !stackClaims.has(row.physicalId) && stackName(row.physicalId) !== scope.stackName))
  }), 'INVALID_REVIEWED_DELETE_EXCLUSIONS')
  const excluded = item => excludedRds.has(key(item)) || reviewedHolds.has(key(item)) ||
    ((item.resourceType ?? item.data?.resourceType) === 'AWS::CloudFormation::Stack' && excludedStack(item.physicalId)) ||
    (exclusions.registeredDomains === true && item.kind === 'registered-domain')
  const unresolvedReviews = new Map((settings.unresolvedReviews ?? []).map(row => [row.id, row]))
  check(unresolvedReviews.size === (settings.unresolvedReviews ?? []).length && [...unresolvedReviews.values()].every(row =>
    present(row.id) && digest.test(row.evidenceSha256 ?? '')), 'INVALID_DELETE_EVIDENCE_HOLD')
  check(stackClaims.size === (settings.stacks ?? []).length && assets.size === (settings.assets ?? []).length &&
    containers.size === (settings.containers ?? []).length,
    'DUPLICATE_REVIEWED_DELETE_IDENTITY')
  check([...stackClaims.values()].every(row => {
    const match = stackIdPattern.exec(row.stackId)
    const detach = row.detachImports
    const reviewedOutputs = detach && detach.outputs && typeof detach.outputs === 'object' && !Array.isArray(detach.outputs)
      ? Object.entries(detach.outputs) : []
    return match?.[2] === scope.account && ['exclusive', 'mixed'].includes(row.mode) &&
      (row.disableTerminationProtection === undefined || (row.mode === 'exclusive' && row.disableTerminationProtection === true)) &&
      [row.reviewedOriginalSha256, row.reviewedOriginalBodySha256].every(value => value === undefined || digest.test(value)) &&
      (row.reviewedMembers === undefined || (row.reviewedMembers && typeof row.reviewedMembers === 'object' &&
        !Array.isArray(row.reviewedMembers) && Object.entries(row.reviewedMembers).every(([id, member]) =>
          /^[A-Za-z][A-Za-z0-9]*$/.test(id) && present(member?.type) && present(member?.physicalId)))) &&
      (row.afterStacks === undefined || (row.mode === 'exclusive' && Array.isArray(row.afterStacks) &&
        uniq(row.afterStacks).length === row.afterStacks.length && row.afterStacks.every(id => id !== row.stackId &&
          stackIdPattern.exec(id)?.[2] === scope.account && (id === settings.platformStackId || stackClaims.has(id))))) &&
      digest.test(row.evidenceSha256 ?? '') && (row.mode !== 'mixed' ||
        (Array.isArray(row.logicalIds) &&
          (detach ? row.logicalIds.length === 0 : row.logicalIds.length > 0) &&
          row.logicalIds.every(id => /^[A-Za-z][A-Za-z0-9]*$/.test(id)) && uniq(row.logicalIds).length === row.logicalIds.length)) &&
      (!detach || row.mode === 'mixed' && detach.sourceStackId !== row.stackId &&
        stackIdPattern.exec(detach.sourceStackId)?.[2] === scope.account && regionOf(detach.sourceStackId) === regionOf(row.stackId) &&
        digest.test(detach.templateSha256 ?? '') && reviewedOutputs.length > 0 &&
        reviewedOutputs.every(([name, exportName]) => /^[A-Za-z][A-Za-z0-9]*$/.test(name) && present(exportName)))
  }), 'INVALID_REVIEWED_STACK_SCOPE')
  check([...assets.values()].every(row => present(row.kind) && present(row.physicalId) && regionPattern.test(row.region) &&
    ['exclusive', 'shared-association', 'provider-history'].includes(row.ownership) &&
    ['delete', 'detach', 'retain', 'history'].includes(row.action) && Array.isArray(row.consumers) &&
    row.consumers.every(present) && digest.test(row.evidenceSha256 ?? '') && digest.test(row.identitySha256 ?? '') &&
    (row.ownership === 'exclusive' || row.action !== 'delete') && (row.ownership !== 'provider-history' || row.action === 'history')),
  'INVALID_REVIEWED_ASSET_SCOPE')
  check([...containers.values()].every(row => ['bucket', 'hosted-zone', 'ecs-cluster', 'load-balancer', 'ecr-repository'].includes(row.kind) &&
    present(row.physicalId) && regionPattern.test(row.region) && digest.test(row.identitySha256 ?? '')), 'INVALID_REVIEWED_SHARED_CONTAINER')
  check([...containers.keys()].every(id => !assets.has(id)), 'CONFLICTING_REVIEWED_SHARED_CONTAINER_ACTION')
  check([...assets.values()].every(item => !excluded(item)), 'EXCLUDED_RESOURCE_IN_DELETE_SCOPE')

  async function inventory({ previousObjects = [] } = {}) {
    check(previousObjects.every(item => !excluded(item)), 'EXCLUDED_RESOURCE_IN_DELETE_SCOPE')
    const objects = new Map()
    const blockers = new Map()
    const coverage = new Map()
    const observed = new Map()
    const stacks = new Map()
    const linked = new Map()
    const recordZones = new Map()
    const verifiedLocks = new Map()
    const previous = new Map(previousObjects.map(row => [key(row), row]))
    const bucketRegions = new Map()
    const exactAbsences = new Set()
    const bucketGuards = new Map()
    let rootStack

    const block = (id, code) => blockers.set(id + ':' + code, { id, code })
    for (const id of unresolvedReviews.keys()) block(id, 'REVIEWED_DISPOSITION_EVIDENCE_REQUIRED')
    const read = async (id, fn) => {
      try {
        const result = await fn()
        coverage.set(id, { id, state: 'checked' })
        return result
      } catch (error) {
        const code = unknownCode(error)
        coverage.set(id, { id, state: 'unconfirmed', code })
        block(id, code)
        return null
      }
    }
    const found = (kind, region, physicalId, row) => {
      check(present(physicalId), 'PROVIDER_PHYSICAL_ID_MISSING')
      region = regionFor(kind, region)
      const item = { kind, region, physicalId }
      const id = key(item)
      check(!observed.has(id), 'DUPLICATE_PROVIDER_PHYSICAL_ID')
      observed.set(id, { ...item, row })
    }
    const foundChild = (kind, region, physicalId, row) => {
      const existing = scoped && observed.get(key({ kind, region: regionFor(kind, region), physicalId }))
      if (!existing) return found(kind, region, physicalId, row)
      check(identitySha256(kind, physicalId, existing.row) === identitySha256(kind, physicalId, row),
        'SCOPED_CHILD_IDENTITY_CHANGED')
    }
    const put = item => {
      const id = key(item)
      check(!excluded(item), 'EXCLUDED_RESOURCE_IN_DELETE_SCOPE')
      check(!objects.has(id), 'DUPLICATE_PLATFORM_PHYSICAL_ID')
      const row = { ...item, id, evidence: uniq(item.evidence).sort(), consumers: uniq(item.consumers ?? []).sort(),
        after: uniq(item.after ?? []).sort(), data: compact(item.data ?? {}), observation: compact(item.observation ?? {}) }
      objects.set(id, row)
      return row
    }
    rootStack = settings.materialScope && !settings.platformStackId ? undefined : await read('root-stack', async () => {
      const id = settings.platformStackId
      const subject = id ?? scope.stackName
      if (id) check(regionOf(id) === scope.region && stackName(id) === scope.stackName && stackIdPattern.exec(id)?.[2] === scope.account,
        'PLATFORM_STACK_ID_MISMATCH')
      const response = await request('cloudformation', 'describe-stacks', { StackName: subject }, scope.region)
        .catch(error => { if (exactAbsent(error, subject)) return { Stacks: [] }; throw error })
      check(Array.isArray(response.Stacks) && response.Stacks.length <= 1, 'PLATFORM_STACK_SCOPE')
      const row = response.Stacks[0]
      if (row) check(row.StackName === scope.stackName && stackName(row.StackId) === scope.stackName &&
        regionOf(row.StackId) === scope.region && stackIdPattern.exec(row.StackId)?.[2] === scope.account &&
        (!id || id === row.StackId), 'PLATFORM_STACK_ID_MISMATCH')
      return row
    })
    if (!settings.materialScope && !settings.platformStackId && !rootStack && !previousObjects.length) block('root-stack', 'PLATFORM_STACK_NOT_BOUND')
    const platformStackId = rootStack?.StackId ?? settings.platformStackId ??
      previousObjects.find(row => row.kind === 'stack' && stackName(row.physicalId) === scope.stackName)?.physicalId
    const enabled = scoped ? [] : await read('enabled-regions', async () => {
      const result = await request('ec2', 'describe-regions', { AllRegions: false }, scope.region)
      check(Array.isArray(result.Regions) && result.Regions.every(row => regionPattern.test(row.RegionName)),
        'ENABLED_REGION_SCOPE_UNCONFIRMED')
      return result.Regions.map(row => row.RegionName)
    })
    const scopedRegions = scoped ? [...stackClaims.values(), ...assets.values(), ...containers.values()]
      .filter(item => !globalKinds.has(item.kind)).map(item => item.region ?? regionOf(item.stackId)) : []
    const regions = uniq([scope.region, ...(settings.regions ?? enabled ?? []), ...scopedRegions]).sort()
    check(regions.every(region => regionPattern.test(region)), 'INVALID_DELETE_REGIONS')
    for (const region of enabled ?? []) if (!regions.includes(region)) block(region, 'ENABLED_REGION_NOT_IN_SCOPE')
    for (const item of [...stackClaims.values(), ...assets.values(), ...containers.values()]) {
      const region = item.region ?? regionOf(item.stackId)
      if (!regions.includes(region) && !globalKinds.has(item.kind)) block(region, 'APPROVED_ASSET_REGION_NOT_IN_SCOPE')
    }

    for (const region of scoped ? [] : regions) {
      await read(region + '/stack-discovery', async () => {
        const rows = await pages(request, 'cloudformation', 'list-stacks', {}, 'StackSummaries', { region, requireArray: true })
        for (const row of rows) {
          if (row.StackStatus === 'DELETE_COMPLETE') continue
          check(regionOf(row.StackId) === region && stackIdPattern.exec(row.StackId)?.[2] === scope.account &&
            stackName(row.StackId) === row.StackName, 'CANDIDATE_STACK_ID_SCOPE')
          if (excludedStack(row.StackId, region)) {
            if ([row.ParentId, row.RootId].some(id => id && id !== row.StackId &&
              (id === platformStackId || stackClaims.has(id) || previousObjects.some(item => item.physicalId === id)))) {
              block(row.StackId, 'EXCLUDED_RESOURCE_INCLUDED_IN_STACK_DELETION')
            }
            continue
          }
          const candidate = row.StackId === platformStackId || stackClaims.has(row.StackId) || row.RootId === platformStackId ||
            Boolean(row.ParentId && stackClaims.has(row.ParentId)) || previousObjects.some(item => item.physicalId === row.StackId) ||
            nameMatches(row.StackName, hints)
          if (candidate) stacks.set(row.StackId, { summary: row, claim: stackClaims.get(row.StackId) })
        }
      })
    }
    if (scoped && rootStack && rootStack.StackStatus !== 'DELETE_COMPLETE') {
      stacks.set(platformStackId, { summary: rootStack, claim: stackClaims.get(platformStackId) })
    }
    for (const [id, claim] of stackClaims) if (!stacks.has(id) && (!scoped || id !== platformStackId)) {
      await read(id, async () => {
        const result = await request('cloudformation', 'describe-stacks', { StackName: id }, regionOf(id))
          .catch(error => { if (exactAbsent(error, id)) return { Stacks: [] }; throw error })
        check(Array.isArray(result.Stacks) && result.Stacks.length <= 1, 'EXACT_HISTORIC_STACK_READ_UNCONFIRMED')
        if (result.Stacks[0]?.StackStatus === 'DELETE_COMPLETE') return
        if (result.Stacks[0]?.StackId === id) {
          if (!scoped) block(id, 'EXPECTED_STACK_MISSING_FROM_LIST')
          stacks.set(id, { summary: result.Stacks[0], claim })
          return
        }
        check(result.Stacks.length === 0, 'EXACT_HISTORIC_STACK_READ_UNCONFIRMED')
      })
    }
    if (rootStack && rootStack.StackStatus !== 'DELETE_COMPLETE' && !stacks.has(rootStack.StackId)) {
      // A disagreement between ListStacks and DescribeStacks is not an empty inventory.
      block(rootStack.StackId, 'ROOT_STACK_LIST_READBACK_MISMATCH')
      stacks.set(rootStack.StackId, { summary: rootStack })
    }

    for (const [id, stack] of stacks) {
      if (id !== platformStackId && !stack.claim && (!platformStackId || stack.summary.RootId !== platformStackId) &&
        !previousObjects.some(item => item.physicalId === id)) {
        block(id, 'CANDIDATE_STACK_OWNERSHIP_UNCONFIRMED')
        continue
      }
      const region = regionOf(id)
      await read(id, async () => {
        const { Stacks } = await request('cloudformation', 'describe-stacks', { StackName: id }, region)
        check(Stacks?.length === 1 && Stacks[0].StackId === id, 'STACK_DESCRIBE_BINDING')
        stack.live = Stacks[0]
        const partial = settings.materialScope && ['CREATE_FAILED', 'ROLLBACK_COMPLETE', 'ROLLBACK_FAILED', 'DELETE_FAILED'].includes(stack.live.StackStatus)
        check(partial || ['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE'].includes(stack.live.StackStatus),
          'STACK_NOT_STABLE_FOR_INVENTORY')
        const result = await request('cloudformation', 'get-template', { StackName: id, TemplateStage: 'Original' }, region)
        stack.template = typeof result.TemplateBody === 'string' ? JSON.parse(result.TemplateBody) : result.TemplateBody
        check(stack.template?.Resources && typeof stack.template.Resources === 'object', 'STACK_ORIGINAL_INVALID')
        const resources = await pages(request, 'cloudformation', 'list-stack-resources', { StackName: id }, 'StackResourceSummaries',
          { region, requireArray: true })
        check(!partial || resources.every(row => row.PhysicalResourceId || ['CREATE_FAILED', 'DELETE_COMPLETE'].includes(row.ResourceStatus)),
          'PARTIAL_STACK_PHYSICAL_BINDING_UNCONFIRMED')
        const active = resources.filter(row => row.ResourceStatus !== 'DELETE_COMPLETE' && (!partial || Boolean(row.PhysicalResourceId)))
        check(uniq(active.map(row => row.LogicalResourceId)).length === active.length && active.every(row =>
          present(row.PhysicalResourceId) && row.ResourceType === stack.template.Resources[row.LogicalResourceId]?.Type) &&
          (partial || active.length === Object.keys(stack.template.Resources).length), 'STACK_TEMPLATE_RESOURCES_UNCONFIRMED')
        stack.materialPartial = partial
        stack.bindings = Object.fromEntries(active.map(row => [row.LogicalResourceId,
          { type: row.ResourceType, physicalId: row.PhysicalResourceId }]))
        const claim = stack.claim
        const priorChange = previous.get(key({ kind: 'stack-change', region, physicalId: id }))
        const priorStack = previous.get(key({ kind: 'stack', region, physicalId: id }))
        const ownedPhase = (priorChange?.data.targetTemplateSha256 === hash(stack.template) &&
          hash(stack.bindings) === hash(Object.fromEntries(Object.entries(priorChange.data.resourceBindings)
            .filter(([name]) => !priorChange.data.removeLogicalIds.includes(name))))) ||
          (priorStack?.data.templateSha256 === hash(stack.template) && hash(stack.bindings) === hash(priorStack.data.resourceBindings))
        if (claim && !ownedPhase) {
          const originalBody = typeof result.TemplateBody === 'string' ? result.TemplateBody : JSON.stringify(result.TemplateBody)
          check((!claim.reviewedOriginalSha256 || hash(stack.template) === claim.reviewedOriginalSha256) &&
            (!claim.reviewedOriginalBodySha256 || createHash('sha256').update(originalBody).digest('hex') === claim.reviewedOriginalBodySha256) &&
            (!claim.reviewedMembers || hash(stack.bindings) === hash(claim.reviewedMembers)), 'REVIEWED_STACK_BASELINE_CHANGED')
        }
        stack.importers = new Map()
        for (const output of stack.live.Outputs ?? []) {
          if (!output.ExportName) continue
          const list = await pages(request, 'cloudformation', 'list-imports', { ExportName: output.ExportName }, 'Imports',
            { region, requireArray: true }).catch(error => {
              const name = output.ExportName
              if (error?.providerCode === 'ValidationError' &&
                [name, '"' + name + '"', "'" + name + "'"].some(value =>
                  [`Export ${value} is not imported by any stack`, `Export ${value} is not imported by any stack.`].includes(error.providerDetail))) return []
              throw error
            })
          check(list.every(present), 'STACK_IMPORTER_UNCONFIRMED')
          stack.importers.set(output.OutputKey, list)
        }
        const final = await request('cloudformation', 'describe-stacks', { StackName: id }, region)
        check(final.Stacks?.length === 1 && hash(final.Stacks[0]) === hash(stack.live), 'STACK_CHANGED_DURING_INVENTORY')
        stack.owned = id === platformStackId || stack.claim ||
          (Boolean(platformStackId) && stack.live.RootId === platformStackId) ||
          (Boolean(platformStackId) && stacks.get(platformStackId)?.bindings &&
            Object.values(stacks.get(platformStackId).bindings).some(row => row.type === 'AWS::CloudFormation::Stack' && row.physicalId === id))
      })
      if (!stack.template || !stack.bindings || !stack.importers || !stack.owned) {
        block(id, stack.owned ? 'STACK_OWNERSHIP_READ_INCOMPLETE' : 'CANDIDATE_STACK_OWNERSHIP_UNCONFIRMED')
        continue
      }
      const logicalIds = stack.claim?.mode === 'mixed' ? stack.claim.logicalIds : Object.keys(stack.bindings)
      for (const logicalId of logicalIds) {
        const row = stack.bindings[logicalId]
        if (!row) {
          if (!previousObjects.length) block(id + '/' + logicalId, 'REVIEWED_STACK_MEMBER_MISSING')
          continue
        }
        const kind = resourceKinds[row.type] ?? 'cfn-resource'
        const resourceRegion = regionFor(kind, region)
        const physicalId = kind === 'hosted-zone' ? row.physicalId.replace(/^\/hostedzone\//, '') : row.physicalId
        const identity = { kind, region: resourceRegion, physicalId }
        const associationId = key(identity)
        check(!linked.has(associationId), 'MULTIPLE_STACKS_CLAIM_PHYSICAL_RESOURCE')
        linked.set(associationId, { ...identity, stackId: id, logicalId, resourceType: row.type,
          retentionPolicy: stack.template.Resources[logicalId].DeletionPolicy })
        if (scoped && row.type === 'AWS::CloudFormation::Stack' && !stacks.has(physicalId)) {
          block(associationId, 'NESTED_STACK_NOT_IN_SCOPED_DELETE_CONFIGURATION')
        }
        if (kind === 'dns-record') {
          const properties = stack.template.Resources[logicalId].Properties
          const parameters = Object.fromEntries((stack.live.Parameters ?? []).map(entry => [entry.ParameterKey, entry.ParameterValue]))
          const resolve = value => typeof value === 'string' ? value : value?.Ref ?
            stack.bindings[value.Ref]?.physicalId ?? parameters[value.Ref] : undefined
          const zone = resolve(properties?.HostedZoneId)?.replace(/^\/hostedzone\//, '')
          const name = resolve(properties?.Name)
          if (!present(zone) || !present(name) || !present(properties.Type)) {
            block(associationId, 'DNS_RECORD_TEMPLATE_BINDING_UNCONFIRMED')
          } else {
            const dnsName = name.endsWith('.') ? name : name + '.'
            recordZones.set(associationId, { zone, recordId: stableRecordId(zone, {
              Name: dnsName, Type: properties.Type, SetIdentifier: resolve(properties.SetIdentifier),
            }) })
          }
        }
      }
    }

    async function scan(source, region, changingInput = {}) {
      return read(region + '/' + source.kind + '/' + source.operation + '/' + hash(changingInput).slice(0, 10), async () => {
        const rows = await pages(request, source.service, source.operation, { ...source.input, ...changingInput }, source.field,
          { requireArray: true, ...source, region })
        for (const row of rows) foundChild(source.kind, region, rawIdentity(source, row), row)
        return rows
      })
    }
    async function scanRegion(region) {
      for (const source of regional) await scan(source, region)
      await read(region + '/ecs-task-definitions/active-inactive-delete-in-progress', async () => {
        const byArn = new Map()
        for (const status of ['ACTIVE', 'INACTIVE', 'DELETE_IN_PROGRESS']) {
          const arns = await pages(request, 'ecs', 'list-task-definitions', { status }, 'taskDefinitionArns',
            { ...lowerMarker, region, requireArray: true })
          for (const arn of arns) {
            check(present(arn) && !byArn.has(arn), 'TASK_DEFINITION_INVENTORY_CHANGED')
            byArn.set(arn, { arn, status })
          }
        }
        for (const [arn, row] of byArn) found('ecs-task-definition', region, arn, row)
      })
    }
    async function readExact(item) {
      const { kind, region, physicalId: id, data = {} } = item
      const subject = key(item)
      if (observed.has(subject) || findAlias(observed, item) || exactAbsences.has(subject)) return
      const collection = exactCollections[kind]
      const direct = directReads[kind]
      const ecs = ['ecs-cluster', 'ecs-service', 'ecs-task-definition'].includes(kind)
      if (!collection && !direct && !ecs) return
      await read(subject + '/exact', async () => {
        const rows = await (async () => {
          if (collection) {
            const [param, ...absentCodes] = collection
            const source = regional.find(candidate => candidate.kind === kind)
            const exactName = ['rds-parameter-group', 'rds-subnet-group'].includes(kind) ? id.split(':').at(-1) : id
            const input = { [param]: /(?:Arns|Ids|Names)$/.test(param) ? [exactName] : exactName,
              ...(kind === 'ecr-repository' && { registryId: scope.account }) }
            return pages(request, source.service, source.operation, input, source.field, { ...source, region, requireArray: true })
              .catch(error => { if (absentCodes.includes(error.providerCode)) return []; throw error })
          }
          if (direct) {
            const [service, op, field, inputFor, , notFound] = direct
            const input = inputFor(id, data)
            check(Object.values(input).every(present), 'SCOPED_ASSET_BINDING_REQUIRED')
            if (['bucket', 'log-group'].includes(kind)) {
              const cursor = kind === 'bucket' ? { output: 'ContinuationToken' } : lowerMarker
              const bounded = kind === 'bucket' ? { ...input, MaxBuckets: 100 } : input
              return (await pages(request, service, op, bounded, field, { ...cursor, region, requireArray: true }))
                .filter(row => at(row, direct[4]) === id)
            }
            const result = await request(service, op, input, region)
              .catch(error => { if ([notFound, notFound + 'Exception'].includes(error.providerCode) && notFound) return null; throw error })
            if (result === null) return []
            const value = field ? at(result, field) : result
            check(value && typeof value === 'object' && !Array.isArray(value), 'SCOPED_ASSET_READBACK_UNCONFIRMED')
            return [value]
          }
          if (kind === 'ecs-task-definition') {
            const family = id.split('/').at(-1).split(':')[0]
            const arns = []
            for (const status of ['ACTIVE', 'INACTIVE', 'DELETE_IN_PROGRESS']) {
              const values = await pages(request, 'ecs', 'list-task-definitions', { familyPrefix: family, status },
                'taskDefinitionArns', { ...lowerMarker, region, requireArray: true })
              arns.push(...values.filter(arn => arn === id).map(arn => ({ arn, status })))
            }
            return arns
          }
          const clusterArn = data.clusterArn ?? (kind === 'ecs-service' && id.includes(':service/') &&
            id.split('/').length === 3 ? id.replace(':service/', ':cluster/').split('/').slice(0, -1).join('/') : undefined)
          check(kind !== 'ecs-service' || present(clusterArn), 'SCOPED_ECS_SERVICE_CLUSTER_REQUIRED')
          const input = kind === 'ecs-service' ? { cluster: clusterArn, services: [id], include: ['TAGS'] } : { clusters: [id] }
          const ecsField = kind === 'ecs-service' ? 'services' : 'clusters'
          const result = await request('ecs', 'describe-' + ecsField, input, region)
          check(Array.isArray(result[ecsField]) && Array.isArray(result.failures ?? []) &&
            (result.failures ?? []).every(row => row.reason === 'MISSING' && (row.arn === id || row.arn?.endsWith('/' + id))) &&
            result[ecsField].length + (result.failures?.length ?? 0) === 1, 'SCOPED_ECS_READBACK_UNCONFIRMED')
          return result[ecsField].filter(row => kind !== 'ecs-cluster' || row.status !== 'INACTIVE')
        })()
        check(rows.length <= 1, 'SCOPED_ASSET_IDENTITY_AMBIGUOUS')
        if (!rows.length) {
          exactAbsences.add(subject)
          return
        }
        let [row] = rows
        let physicalId = collection ? rawIdentity(regional.find(candidate => candidate.kind === kind), row) :
          direct ? direct[4] ? at(row, direct[4]) : id :
            kind === 'ecs-task-definition' ? row.arn : kind === 'ecs-cluster' ? row.clusterArn : row.serviceArn
        if (kind === 'hosted-zone') physicalId = physicalId?.replace(/^\/hostedzone\//, '')
        for (const subject of [physicalId, row.Arn, row.ARN, row.repositoryArn, row.DBInstanceArn]) {
          const arnInfo = /^arn:aws:[^:]+:([^:]*):([^:]*):/.exec(subject ?? '')
          check(!arnInfo || (!arnInfo[1] || arnInfo[1] === region) && (!arnInfo[2] || arnInfo[2] === scope.account),
            'SCOPED_ASSET_PROVIDER_SCOPE_MISMATCH')
        }
        const aliases = [directAliases[kind] ? at(row, directAliases[kind]) : undefined,
          kind === 'ecs-cluster' ? physicalId?.split('/').at(-1) : undefined,
          kind === 'rds-subnet-group' ? row.DBSubnetGroupArn : undefined,
          kind === 'rds-parameter-group' ? row.DBParameterGroupArn : undefined]
        check(physicalId === id || aliases.includes(id), 'SCOPED_ASSET_PROVIDER_ID_MISMATCH')
        if (kind === 'ddb-backup') row = { ...row.BackupDetails, ...row.SourceTableDetails }
        if (kind === 'distribution') row = { ...row.DistributionConfig, ...row }
        if (kind === 'kms-key') row = { ...row, KeyArn: row.Arn }
        if (kind === 'origin-access-control') row = row.OriginAccessControlConfig
        if (kind === 'ecs-cluster') row = physicalId
        if (!observed.has(key({ kind, region, physicalId }))) found(kind, region, physicalId, row)
        if (assets.has(subject) || containers.has(subject)) {
          check(id === physicalId, 'SCOPED_EXTERNAL_ASSET_REQUIRES_PROVIDER_ID')
        }
      })
    }
    if (scoped) {
      const related = [...linked.values(), ...assets.values(), ...containers.values(), ...previous.values()]
      for (const item of related) await readExact(item)
      const sharedRouteTable = config.target?.network.applicationRouteTableId
      if (sharedRouteTable) await readExact({ kind: 'route-table', region: scope.region, physicalId: sharedRouteTable })
      for (const zone of uniq([...recordZones.values()].map(row => row.zone).concat([...assets.values()]
        .filter(item => item.kind === 'dns-record').map(item => item.physicalId.split('/')[0])))) {
        await readExact({ kind: 'hosted-zone', region: globalRegion, physicalId: zone })
      }
      for (const instance of observed.values()) if (instance.kind === 'rds-instance') {
        if (instance.row.KmsKeyId) await readExact({ kind: 'kms-key', region: instance.region, physicalId: instance.row.KmsKeyId })
        if (instance.row.MasterUserSecret?.SecretArn) await readExact({ kind: 'secret', region: instance.region,
          physicalId: instance.row.MasterUserSecret.SecretArn })
      }
      for (const item of previousObjects) if (item.kind === 'rds-instance' && item.data?.kmsKeyArn) {
        await readExact({ kind: 'kms-key', region: item.region, physicalId: item.data.kmsKeyArn })
      }
    } else {
      for (let offset = 0; offset < regions.length; offset += 5) {
        await Promise.all(regions.slice(offset, offset + 5).map(scanRegion))
      }
      for (const source of global) {
        if (exclusions.registeredDomains === true && source.kind === 'registered-domain') continue
        await scan(source, globalRegion)
      }
    }

    for (const [id, container] of containers) {
      const current = observed.get(id)
      if (!current || identitySha256(current.kind, current.physicalId, current.row) !== container.identitySha256) {
        block(id, 'SHARED_CONTAINER_PHYSICAL_IDENTITY_UNCONFIRMED')
      }
    }
    const linkedTargets = kind => [...observed.values()].filter(item => item.kind === kind &&
      (linked.has(key(item)) || findLinkedAlias(linked, item) || assets.has(key(item)) || previous.has(key(item)) || containers.has(key(item)) ||
        (kind === 'ddb-table' && reviewedHolds.get(key(item))?.identitySha256)))
    const linkedPhysicalIds = kind => new Set([...linked.values(), ...previous.values()].filter(row => row.kind === kind)
      .map(row => row.physicalId))
    const scanChildren = async (id, run) => read(id, run)
    if (scoped) {
      const databases = new Map(previousObjects.filter(item => item.kind === 'rds-instance' && item.data?.dbiResourceId)
        .map(item => [item.data.dbiResourceId, { dbi: item.data.dbiResourceId, arn: item.data.resourceArn }]))
      for (const { row } of linkedTargets('rds-instance')) {
        const target = (settings.databases ?? []).find(item => item.dbiResourceId === row.DbiResourceId &&
          item.instanceIdentifier === row.DBInstanceIdentifier && (settings.developmentRdsDeletion === 'aws-only/v1'
            ? item.resourceArn === row.DBInstanceArn : item.host === row.Endpoint?.Address))
        if (target) databases.set(row.DbiResourceId, { dbi: row.DbiResourceId, arn: row.DBInstanceArn })
      }
      for (const { dbi, arn } of databases.values()) for (const region of regions) {
        await read(region + '/rds-copies/' + dbi, async () => {
          check(/^db-[A-Za-z0-9]+$/.test(dbi) && arn?.startsWith('arn:aws:rds:') && arn.split(':')[4] === scope.account,
            'SCOPED_DATABASE_STORAGE_BINDING_UNCONFIRMED')
          const input = { DbiResourceId: dbi }
          const snapshots = await pages(request, 'rds', 'describe-db-snapshots', input, 'DBSnapshots',
            { output: 'Marker', region, requireArray: true })
          const backups = await pages(request, 'rds', 'describe-db-instance-automated-backups', input, 'DBInstanceAutomatedBackups',
            { output: 'Marker', region, requireArray: true }).catch(error => {
            if (['DBInstanceAutomatedBackupNotFound', 'DBInstanceAutomatedBackupNotFoundFault'].includes(error.providerCode)) return []
            throw error
          })
          const recovery = await pages(request, 'backup', 'list-recovery-points-by-resource', { ResourceArn: arn }, 'RecoveryPoints',
            { region, requireArray: true })
          check([...snapshots, ...backups].every(row => row.DbiResourceId === dbi) &&
            recovery.every(row => !row.ResourceArn || row.ResourceArn === arn), 'SCOPED_DATABASE_COPY_BINDING_MISMATCH')
          for (const [kind, rows, id] of [
            ['rds-snapshot', snapshots, 'DBSnapshotIdentifier'],
            ['rds-automated-backup', backups, 'DBInstanceAutomatedBackupsArn'],
            ['backup-recovery-point', recovery, 'RecoveryPointArn'],
          ]) for (const row of rows) {
            const value = kind === 'backup-recovery-point' ? { ...row, ResourceArn: arn } : row
            foundChild(kind, region, row[id], value)
          }
        })
      }
      for (const group of linkedTargets('security-group')) {
        const filter = { Filters: [{ Name: 'group-id', Values: [group.physicalId] }] }
        const rules = await read(key(group) + '/rules', () => pages(request, 'ec2', 'describe-security-group-rules', filter,
          'SecurityGroupRules', { region: group.region, requireArray: true }))
        for (const row of rules ?? []) {
          const subject = key({ kind: 'security-group-rule', region: group.region, physicalId: row.SecurityGroupRuleId })
          if (row.GroupId !== group.physicalId) block(subject, 'SCOPED_SECURITY_GROUP_BINDING_MISMATCH')
          else if (!observed.has(subject)) found('security-group-rule', group.region, row.SecurityGroupRuleId, row)
        }
      }
      for (const region of regions) {
        const groups = linkedTargets('security-group').filter(item => item.region === region).map(item => item.physicalId)
        if (!groups.length) continue
        const input = { Filters: [{ Name: 'group-id', Values: groups }] }
        await read(region + '/scoped-security-group-interfaces', async () => {
          const rows = await pages(request, 'ec2', 'describe-network-interfaces', input, 'NetworkInterfaces',
            { region, requireArray: true })
          for (const row of rows) {
            check(row.Groups?.some(group => groups.includes(group.GroupId)), 'SCOPED_INTERFACE_SECURITY_GROUP_MISMATCH')
            foundChild('network-interface', region, row.NetworkInterfaceId, row)
          }
        })
      }
      for (const table of linkedTargets('ddb-table')) {
        const summaries = await read(key(table) + '/backups', () => pages(request, 'dynamodb', 'list-backups',
          { TableName: table.physicalId }, 'BackupSummaries', { region: table.region, output: 'LastEvaluatedBackupArn',
            param: 'ExclusiveStartBackupArn', requireArray: true }))
        for (const row of summaries ?? []) if (row.TableId === table.row.TableId) {
          await readExact({ kind: 'ddb-backup', region: table.region, physicalId: row.BackupArn })
        }
      }
    }
    for (const table of linkedTargets('ddb-table')) {
      if (scoped && table.row.TableName === table.physicalId && present(table.row.TableId) &&
        table.row.TableArn === `arn:aws:dynamodb:${table.region}:${scope.account}:table/${table.physicalId}`) continue
      await scanChildren(key(table) + '/physical-table', async () => {
        const { Table } = await request('dynamodb', 'describe-table', { TableName: table.physicalId }, table.region)
        check(Table?.TableName === table.physicalId && present(Table.TableId) &&
          Table.TableArn === `arn:aws:dynamodb:${table.region}:${scope.account}:table/${table.physicalId}`, 'DYNAMODB_TABLE_ID_UNCONFIRMED')
        table.row = Table
      })
    }
    const relatedKeys = uniq([...linkedTargets('rds-instance').map(item => item.row.KmsKeyId),
      ...(scoped ? previousObjects.filter(item => item.kind === 'rds-instance').map(item => item.data?.kmsKeyArn) : [])].filter(present))
    for (const arn of relatedKeys) {
      const keyItem = [...observed.values()].find(item => item.kind === 'kms-key' && item.physicalId === arn)
      if (!keyItem) {
        block(arn, 'RDS_STORAGE_KEY_IDENTITY_UNCONFIRMED')
        continue
      }
      await scanChildren(key(keyItem) + '/storage-key-owner', async () => {
        const { KeyMetadata } = await request('kms', 'describe-key', { KeyId: arn }, keyItem.region)
        check(KeyMetadata?.Arn === arn && KeyMetadata.AWSAccountId === scope.account &&
          ['AWS', 'CUSTOMER'].includes(KeyMetadata.KeyManager), 'STORAGE_KEY_OWNER_UNCONFIRMED')
        keyItem.row.KeyManager = KeyMetadata.KeyManager
      })
    }
    for (const claim of assets.values()) if (claim.kind === 'ddb-record') {
      await scanChildren(key(claim) + '/readonly-ownership', async () => {
        const { tableName, tableArn, tableId, key: rowKey, ownerAttribute, ownerValue } = claim.data ?? {}
        const fields = Object.entries(rowKey ?? {})
        const fieldName = /^[A-Za-z0-9_.-]{1,255}$/
        check(claim.ownership === 'shared-association' && claim.action === 'detach' && present(tableId) &&
          /^[A-Za-z0-9_.-]{3,255}$/.test(tableName ?? '') && tableName !== scope.coordinationTable &&
          tableArn === `arn:aws:dynamodb:${claim.region}:${scope.account}:table/${tableName}` &&
          fieldName.test(ownerAttribute ?? '') && present(ownerValue) && fields.length >= 1 && fields.length <= 2 &&
          fields.every(([field, value]) => fieldName.test(field) && Object.keys(value).length === 1 && present(value.S)),
        'DYNAMODB_RECORD_SCOPE_INVALID')
        const { Table } = await request('dynamodb', 'describe-table', { TableName: tableName }, claim.region)
        check(Table?.TableArn === tableArn && Table.TableId === tableId &&
          hash(Table.KeySchema?.map(field => field.AttributeName).sort() ?? null) === hash(fields.map(([field]) => field).sort()),
        'DYNAMODB_RECORD_TABLE_ID_CHANGED')
        const { Item } = await request('dynamodb', 'get-item', { TableName: tableName, Key: rowKey, ConsistentRead: true,
          ProjectionExpression: '#ownership', ExpressionAttributeNames: { '#ownership': ownerAttribute } }, claim.region)
        if (Item === undefined) return
        check(Object.keys(Item).length === 1 && Item[ownerAttribute]?.S === ownerValue, 'DYNAMODB_RECORD_OWNER_CHANGED')
        found('ddb-record', claim.region, claim.physicalId, { tableName, tableArn, tableId, key: rowKey, ownerAttribute, ownerValue })
      })
    }
    for (const cluster of linkedTargets('ecs-cluster')) {
      await scanChildren(key(cluster) + '/children', async () => {
        const clusterArn = cluster.physicalId
        const serviceArns = await pages(request, 'ecs', 'list-services', { cluster: clusterArn }, 'serviceArns',
          { ...lowerMarker, region: cluster.region, requireArray: true })
        for (let i = 0; i < serviceArns.length; i += 10) {
          const batch = serviceArns.slice(i, i + 10)
          const response = await request('ecs', 'describe-services', { cluster: clusterArn, services: batch, include: ['TAGS'] }, cluster.region)
          check(!response.failures?.length && response.services?.length === batch.length &&
            response.services.every(row => batch.includes(row.serviceArn) && row.clusterArn === clusterArn), 'ECS_SERVICE_INVENTORY_UNCONFIRMED')
          for (const service of response.services) foundChild('ecs-service', cluster.region, service.serviceArn, service)
        }
        const tasks = await pages(request, 'ecs', 'list-tasks', { cluster: clusterArn, desiredStatus: 'RUNNING' }, 'taskArns',
          { ...lowerMarker, region: cluster.region, requireArray: true })
        for (let i = 0; i < tasks.length; i += 100) {
          const batch = tasks.slice(i, i + 100)
          const response = await request('ecs', 'describe-tasks', { cluster: clusterArn, tasks: batch }, cluster.region)
          check(!response.failures?.length && response.tasks?.length === batch.length &&
            response.tasks.every(row => batch.includes(row.taskArn) && row.clusterArn === clusterArn), 'ECS_TASK_INVENTORY_UNCONFIRMED')
          for (const row of response.tasks) foundChild('ecs-task', cluster.region, row.taskArn, row)
        }
      })
    }
    for (const loadBalancer of linkedTargets('load-balancer')) {
      await scanChildren(key(loadBalancer) + '/children', async () => {
        const region = loadBalancer.region
        const listeners = await pages(request, 'elbv2', 'describe-listeners', { LoadBalancerArn: loadBalancer.physicalId },
          'Listeners', { ...marker, region, requireArray: true })
        for (const listener of listeners) {
          foundChild('listener', region, listener.ListenerArn, listener)
          const rules = await pages(request, 'elbv2', 'describe-rules', { ListenerArn: listener.ListenerArn }, 'Rules',
            { ...marker, region, requireArray: true })
          for (const row of rules) if (!row.IsDefault) foundChild('listener-rule', region, row.RuleArn,
            { ...row, listenerArn: listener.ListenerArn, loadBalancerArn: loadBalancer.physicalId })
        }
      })
    }
    for (const bus of [...observed.values()].filter(row => row.kind === 'event-bus' && row.row.Name !== 'default')) {
      await scan(namedScan('event-rule', 'events', 'list-rules', 'Rules', 'Arn'), bus.region, { EventBusName: bus.row.Name })
    }
    for (const group of [...observed.values()].filter(row => row.kind === 'scheduler-group')) {
      await scan(namedScan('schedule', 'scheduler', 'list-schedules', 'Schedules', 'Arn'), group.region, { GroupName: group.row.Name })
    }
    for (const rule of linkedTargets('event-rule')) {
      await scanChildren(key(rule) + '/targets', async () => {
        const { Name: ruleName, EventBusName: eventBusName = 'default' } = rule.row
        check(present(ruleName), 'EVENT_RULE_BINDING_UNCONFIRMED')
        const rows = await pages(request, 'events', 'list-targets-by-rule', { Rule: ruleName, EventBusName: eventBusName },
          'Targets', { region: rule.region, requireArray: true })
        for (const row of rows) found('event-target', rule.region, rule.physicalId + '/' + row.Id,
          { ...row, ruleName, eventBusName, ruleArn: rule.physicalId })
      })
    }
    for (const table of [...observed.values()].filter(row => row.kind === 'route-table')) {
      await read(key(table) + '/associated-subnets', async () => {
        check(table.row.Associations === undefined || Array.isArray(table.row.Associations), 'ROUTE_ASSOCIATIONS_UNCONFIRMED')
        for (const row of table.row.Associations ?? []) {
          found('route-association', table.region, row.RouteTableAssociationId, { ...row, RouteTableId: table.physicalId })
        }
      })
    }
    for (const bucket of linkedTargets('bucket')) {
      await scanChildren(key(bucket) + '/objects', async () => {
        const name = bucket.physicalId
        const input = { Bucket: name, ExpectedBucketOwner: scope.account }
        const info = await request('s3api', 'get-bucket-location', input, bucket.region)
        const actualRegion = info.LocationConstraint === 'EU' ? 'eu-west-1' : info.LocationConstraint || globalRegion
        check(regions.includes(actualRegion), 'BUCKET_REGION_OUTSIDE_READ_SCOPE')
        bucketRegions.set(key(bucket), actualRegion)
        const deleteBucket = (linked.has(key(bucket)) && !containers.has(key(bucket))) ||
          assets.get(key(bucket))?.action === 'delete'
        if (scoped && deleteBucket) {
          const response = await request('s3api', 'get-bucket-policy', input, actualRegion)
            .catch(error => { if (error.providerCode === 'NoSuchBucketPolicy') return null; throw error })
          if (response !== null) {
            check(typeof response.Policy === 'string', 'BUCKET_POLICY_READBACK_UNCONFIRMED')
            const guard = planBucketDeleteGuard(JSON.parse(response.Policy), 'arn:aws:s3:::' + name)
            if (guard) bucketGuards.set(key(bucket), { kind: 's3-delete-policy-guard', region: actualRegion, physicalId: name,
              ownership: 'exclusive', action: 'delete', evidence: ['pinned-owned-bucket-policy:' + guard.policySha256],
              data: { bucket: name, bucketRegion: actualRegion, bucketOwnerAccount: scope.account, ...guard } })
          }
        }
        if (scoped && assets.get(key(bucket))?.action === 'retain') return
        const lockConfiguration = await request('s3api', 'get-object-lock-configuration', input, actualRegion).catch(error => {
          if (['ObjectLockConfigurationNotFoundError', 'NoSuchObjectLockConfiguration'].includes(error.providerCode)) {
            return { ObjectLockConfiguration: { ObjectLockEnabled: 'Disabled' } }
          }
          throw error
        })
        const enabled = lockConfiguration.ObjectLockConfiguration?.ObjectLockEnabled
        check(['Enabled', 'Disabled'].includes(enabled), 'BUCKET_OBJECT_LOCK_STATE_UNCONFIRMED')
        const [versions, plain, uploads] = await Promise.all([
          pages(request, 's3api', 'list-object-versions', input, ['Versions', 'DeleteMarkers'], {
            output: ['NextKeyMarker', 'NextVersionIdMarker'], param: ['KeyMarker', 'VersionIdMarker'],
            more: 'IsTruncated', region: actualRegion,
          }),
          pages(request, 's3api', 'list-objects-v2', input, 'Contents', {
            output: 'NextContinuationToken', param: 'ContinuationToken', more: 'IsTruncated', region: actualRegion,
          }),
          pages(request, 's3api', 'list-multipart-uploads', input, 'Uploads', {
            output: ['NextKeyMarker', 'NextUploadIdMarker'], param: ['KeyMarker', 'UploadIdMarker'],
            more: 'IsTruncated', region: actualRegion,
          }),
        ])
        const seenCurrent = new Set()
        for (const row of versions) {
          check(present(row.Key) && present(row.VersionId), 'BUCKET_OBJECT_VERSION_UNCONFIRMED')
          if (row.IsLatest) seenCurrent.add(row.Key)
          const physicalId = name + '/' + row.Key + '#' + row.VersionId
          found('bucket-object', actualRegion, physicalId, compact({
            bucket: name, key: row.Key, versionId: row.VersionId, bucketRegion: actualRegion, etag: row.ETag,
            size: row.Size, lastModified: row.LastModified, deleteMarker: row.Size === undefined,
          }))
          const id = key({ kind: 'bucket-object', region: actualRegion, physicalId })
          if (enabled === 'Enabled' && row.Size !== undefined &&
              ((!containers.has(key(bucket)) && linked.has(key(bucket))) ||
                assets.get(key(bucket))?.ownership === 'exclusive' || assets.has(id))) {
            await read(id + '/retention', async () => {
              const args = { ...input, Key: row.Key, VersionId: row.VersionId }
              const [retention, hold] = await Promise.all([
                request('s3api', 'get-object-retention', args, actualRegion),
                request('s3api', 'get-object-legal-hold', args, actualRegion),
              ])
              const until = retention.Retention?.RetainUntilDate
              const state = hold.LegalHold?.Status
              const mode = retention.Retention?.Mode
              check(state === undefined || ['ON', 'OFF'].includes(state), 'OBJECT_LEGAL_HOLD_UNCONFIRMED')
              check((mode === undefined && until === undefined) ||
                (['GOVERNANCE', 'COMPLIANCE'].includes(mode) && Number.isFinite(Date.parse(until))), 'OBJECT_RETENTION_UNCONFIRMED')
              verifiedLocks.set(id, compact({ hold: state, mode, retainUntil: until }))
              if (assets.get(id)?.action !== 'retain' && (state === 'ON' || Date.parse(until) > Date.now())) {
                block(id, state === 'ON' ? 'OBJECT_LEGAL_HOLD_ACTIVE' : 'OBJECT_RETENTION_ACTIVE')
              }
            })
          }
        }
        for (const row of plain) if (!seenCurrent.has(row.Key)) found('bucket-object', actualRegion, name + '/' + row.Key + '#current',
          { bucket: name, key: row.Key, bucketRegion: actualRegion, etag: row.ETag, size: row.Size, lastModified: row.LastModified })
        for (const row of uploads) {
          check(present(row.Key) && present(row.UploadId), 'BUCKET_UPLOAD_UNCONFIRMED')
          found('bucket-upload', actualRegion, name + '/' + row.Key + '#' + row.UploadId,
            { bucket: name, key: row.Key, uploadId: row.UploadId, bucketRegion: actualRegion, initiated: row.Initiated })
        }
      })
    }
    const exactZones = [...assets.values(), ...reviewedHolds.values()].filter(row => row.kind === 'dns-record')
      .map(row => row.physicalId.split('/')[0])
    const zones = uniq([...linkedTargets('hosted-zone'), ...exactZones.map(zone =>
      observed.get(key({ kind: 'hosted-zone', region: globalRegion, physicalId: zone }))).filter(Boolean), ...[...recordZones.values()].map(({ zone }) =>
      observed.get(key({ kind: 'hosted-zone', region: globalRegion, physicalId: zone }))).filter(Boolean)])
    for (const zone of zones) {
      await scanChildren(key(zone) + '/records', async () => {
        const zoneId = zone.physicalId
        const rows = await pages(request, 'route53', 'list-resource-record-sets', { HostedZoneId: zoneId },
          'ResourceRecordSets', { output: ['NextRecordName', 'NextRecordType', 'NextRecordIdentifier'],
            param: ['StartRecordName', 'StartRecordType', 'StartRecordIdentifier'], more: 'IsTruncated', region: globalRegion, requireArray: true })
        for (const record of rows) if (!(record.Name === zone.row.Name && ['NS', 'SOA'].includes(record.Type))) {
          const physicalId = stableRecordId(zoneId, record)
          found('dns-record', globalRegion, physicalId, { zoneId, record })
        }
      })
    }
    for (const [source, { zone, recordId }] of recordZones) {
      if (!observed.has(key({ kind: 'hosted-zone', region: globalRegion, physicalId: zone })) ||
          !observed.has(key({ kind: 'dns-record', region: globalRegion, physicalId: recordId }))) {
        block(source, 'HOSTED_ZONE_OR_EXACT_DNS_RECORD_UNCONFIRMED')
      }
    }
    for (const repo of linkedTargets('ecr-repository')) {
      if (containers.has(key(repo)) || (scoped && assets.get(key(repo))?.action === 'retain')) continue
      await scanChildren(key(repo) + '/images', async () => {
        const rows = await pages(request, 'ecr', 'list-images', { registryId: scope.account, repositoryName: repo.physicalId },
          'imageIds', { ...lowerMarker, region: repo.region })
        for (const imageDigest of uniq(rows.map(row => row.imageDigest))) {
          check(/^sha256:[a-f0-9]{64}$/.test(imageDigest), 'ECR_IMAGE_DIGEST_UNCONFIRMED')
          found('ecr-image', repo.region, repo.physicalId + '@' + imageDigest, { repositoryName: repo.physicalId, imageDigest })
        }
      })
    }
    for (const vault of [...observed.values()].filter(row => row.kind === 'backup-vault')) {
      await scanChildren(key(vault) + '/recovery-points', async () => {
        const rows = await pages(request, 'backup', 'list-recovery-points-by-backup-vault', { BackupVaultName: vault.row.BackupVaultName },
          'RecoveryPoints', { region: vault.region })
        for (const row of rows) foundChild('backup-recovery-point', vault.region, row.RecoveryPointArn,
          { ...row, BackupVaultName: vault.row.BackupVaultName })
      })
    }

    const databaseNames = new Map((settings.databases ?? []).map(row => [row.dbiResourceId, row]))
    const databaseResources = new Map()
    function databaseData(id, observedRow) {
      const row = observedRow?.row
      const names = databaseNames.get(row?.DbiResourceId)
      if (settings.developmentRdsDeletion === 'aws-only/v1') {
        if (!names || names.instanceIdentifier !== row.DBInstanceIdentifier || names.resourceArn !== row.DBInstanceArn ||
          names.wholeInstance !== true || names.snapshotDisposition !== 'delete' || names.deleteAutomatedBackups !== true ||
          names.evidenceSha256 !== hash([row.DBInstanceArn, row.DbiResourceId])) {
          block(id, 'RDS_WHOLE_INSTANCE_OWNERSHIP_UNVERIFIED')
          return {}
        }
        const disposition = { wholeInstance: true, snapshotDisposition: 'delete', deleteAutomatedBackups: true }
        databaseResources.set(row.DbiResourceId, { instanceIdentifier: row.DBInstanceIdentifier, resourceArn: row.DBInstanceArn,
          dbiResourceId: row.DbiResourceId, ...disposition })
        return { ...disposition, databaseEvidenceSha256: names.evidenceSha256 }
      }
      if (!names || names.instanceIdentifier !== row.DBInstanceIdentifier || names.host !== row.Endpoint?.Address ||
        !digest.test(names.evidenceSha256 ?? '') || !Array.isArray(names.databases) ||
        !names.databases.some(db => db.name === 'techlong_control' && db.owner === 'platform') ||
        uniq(names.databases.map(db => db.name)).length !== names.databases.length ||
        !names.databases.every(db => /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(db.name ?? '') &&
          ['platform', 'tenant', 'external'].includes(db.owner)) ||
        !['delete', 'retain'].includes(names.snapshotDisposition) || typeof names.deleteAutomatedBackups !== 'boolean') {
        block(id, 'DATABASE_NAME_OWNERSHIP_AND_DISPOSITION_UNVERIFIED')
        return {}
      }
      if (names.databases.some(db => db.owner === 'external' ||
        (db.continuing === true && !digest.test(db.migrationReceiptSha256 ?? '')))) {
        block(id, 'EXTERNAL_DATABASE_OR_TENANT_MIGRATION_UNCONFIRMED')
      }
      if (names.snapshotDisposition === 'retain' && !/^[a-z][a-z0-9-]{0,62}$/.test(names.finalSnapshotIdentifier ?? '')) {
        block(id, 'FINAL_SNAPSHOT_IDENTIFIER_REQUIRED')
      }
      const { databases, snapshotDisposition, finalSnapshotIdentifier, deleteAutomatedBackups } = names
      databaseResources.set(row.DbiResourceId, { instanceIdentifier: row.DBInstanceIdentifier, resourceArn: row.DBInstanceArn,
        dbiResourceId: row.DbiResourceId, databases, snapshotDisposition, finalSnapshotIdentifier, deleteAutomatedBackups })
      return { databases, snapshotDisposition, finalSnapshotIdentifier, deleteAutomatedBackups,
        databaseEvidenceSha256: names.evidenceSha256 }
    }

    // Re-establish the immutable storage pivot after the owning stack or instance has disappeared.
    for (const prior of previousObjects) if (prior.kind === 'rds-instance' && prior.data?.dbiResourceId) {
      databaseResources.set(prior.data.dbiResourceId, { instanceIdentifier: prior.physicalId, ...prior.data })
    }

    const dependencyStacks = new Map()
    const earlyStages = new Map()
    const reviewedDetachments = new Map()
    const settledDetachments = new Set()
    for (const [id, stack] of stacks) {
      const detach = stack.claim?.detachImports
      if (!detach || !stack.owned || !stack.bindings || !stack.importers) continue
      const prior = previous.get(key({ kind: 'stack-change', region: regionOf(id), physicalId: id }))
      const templateSha256 = hash(stack.template)
      if (prior && hash(prior.data.detachImports ?? null) === hash(detach) &&
          templateSha256 === prior.data.targetTemplateSha256 && hash(stack.bindings) === hash(prior.data.resourceBindings) &&
          (stack.live.RoleARN ?? null) === prior.data.roleArn &&
          !(stack.live.Outputs ?? []).some(row => Object.hasOwn(detach.outputs, row.OutputKey))) {
        settledDetachments.add(id)
        continue
      }
      const source = stacks.get(detach.sourceStackId)
      const exports = new Set(Object.values(detach.outputs))
      const boundExports = (source?.live?.Outputs ?? []).filter(row => source.importers?.get(row.OutputKey)?.some(name =>
        name === id || name === stack.live.StackName)).map(row => row.ExportName)
      if (detach.sourceStackId !== platformStackId || templateSha256 !== detach.templateSha256 ||
          !source?.owned || !source.importers || hash(uniq(boundExports).sort()) !== hash([...exports].sort())) {
        block(id, 'MIXED_STACK_PLATFORM_IMPORT_BINDING_CHANGED')
        continue
      }
      try {
        reviewedDetachments.set(id, { detach, exports, target: reviewedImportRemoval(stack.template, detach.outputs) })
      } catch (error) {
        block(id, unknownCode(error))
      }
    }
    for (const [id, stack] of stacks) {
      if (!stack.owned || !stack.bindings || !stack.importers) continue
      const mixed = stack.claim?.mode === 'mixed'
      const outputOnly = reviewedDetachments.get(id)
      if (settledDetachments.has(id)) continue
      const logicalIds = mixed ? stack.claim.logicalIds.filter(name => stack.bindings[name]) : Object.keys(stack.bindings)
      if (!logicalIds.length && !outputOnly && !settings.materialScope) continue
      const priorStack = previous.get(key({ kind: mixed ? 'stack-change' : 'stack', region: regionOf(id), physicalId: id }))
      const remaining = Object.entries(stack.template.Resources).filter(([name]) => !logicalIds.includes(name))
      if (mixed && remaining.some(([, resource]) => references(resource).some(name => logicalIds.includes(name)))) {
        block(id, 'MIXED_STACK_EXTERNAL_RESOURCE_DEPENDENCY')
      }
      const removeOutputNames = outputOnly ? Object.keys(outputOnly.detach.outputs).sort() : Object.entries(stack.template.Outputs ?? {})
        .filter(([, output]) => references(output).some(name => logicalIds.includes(name))).map(([name]) => name).sort()
      const imports = [...stack.importers.entries()].filter(([name]) => !mixed || removeOutputNames.includes(name))
        .flatMap(([outputKey, items]) => items.map(name => ({ outputKey, name })))
      const currentConsumers = uniq(imports.map(({ outputKey, name }) => {
        const importer = [...stacks].find(([physicalId, subject]) => regionOf(physicalId) === regionOf(id) &&
          (name === subject.live?.StackName || name === physicalId))
        const exportName = stack.live.Outputs?.find(row => row.OutputKey === outputKey)?.ExportName
        const reviewed = importer && reviewedDetachments.get(importer[0])
        if (!importer?.[1].owned || (importer[1].claim?.mode === 'mixed' &&
          !(reviewed?.detach.sourceStackId === id && reviewed.exports.has(exportName)))) block(id, 'EXTERNAL_STACK_IMPORTER')
        return importer?.[0] ?? name
      })).sort()
      const pinnedConsumers = priorStack?.consumers
      if (pinnedConsumers && currentConsumers.some(consumer => !pinnedConsumers.includes(consumer))) {
        block(id, 'NEW_STACK_IMPORTER_OUTSIDE_APPROVAL')
      }
      const importConsumerIds = pinnedConsumers ?? currentConsumers
      if (!mixed && priorStack?.data.originalTemplateSha256 &&
          hash(stack.template) === priorStack.data.templateSha256 &&
          hash(stack.bindings) === hash(priorStack.data.resourceBindings) &&
          (stack.live.RoleARN ?? null) === priorStack.data.roleArn) {
        const exact = put({ ...priorStack, after: [] })
        dependencyStacks.set(id, exact)
        continue
      }
      const retainedInstances = logicalIds.filter(name => stack.bindings[name].type === 'AWS::RDS::DBInstance')
      let laterTemplate = stack.template
      let laterBindings = stack.bindings
      const rdsStageMembers = mixed ? [] : retainedInstances
      const networkFirst = settings.developmentRdsDeletion === 'aws-only/v1' && !mixed && !stack.materialPartial &&
        logicalIds.some(name => stack.bindings[name].type === 'AWS::ElasticLoadBalancingV2::LoadBalancer')
      let detach
      if (rdsStageMembers.length || networkFirst) {
        if (stack.materialPartial) block(id, 'PARTIAL_STACK_RDS_REQUIRES_PROVIDER_RECOVERY')
        if (rdsStageMembers.some(name => stack.template.Resources[name].DeletionPolicy !== 'Retain')) {
          block(id, 'RDS_STACK_REMOVAL_REQUIRES_EXPLICIT_RETAIN')
        }
        const candidateWorkload = logicalIds.filter(name => (earlyWorkloads.has(resourceKinds[stack.bindings[name].type]) ||
          networkFirst && ['load-balancer', 'listener'].includes(resourceKinds[stack.bindings[name].type])) &&
          !['Retain', 'RetainExceptOnCreate', 'Snapshot'].includes(stack.template.Resources[name].DeletionPolicy))
        const removals = uniq([...rdsStageMembers, ...candidateWorkload]).sort()
        laterTemplate = structuredClone(stack.template)
        laterBindings = { ...stack.bindings }
        for (const name of removals) {
          delete laterTemplate.Resources[name]
          delete laterBindings[name]
        }
        const outputRemovals = Object.entries(laterTemplate.Outputs ?? {})
          .filter(([, output]) => references(output).some(ref => removals.includes(ref)))
          .map(([name]) => name).sort()
        for (const name of outputRemovals) delete laterTemplate.Outputs[name]
        if (references(laterTemplate.Resources).some(name => removals.includes(name))) {
          block(id, 'RETAINED_RDS_OR_WORKLOAD_REFERENCED_WITHIN_REMAINDER')
        }
        const deletePolicyLogicalIds = Object.keys(laterTemplate.Resources).filter(name =>
          laterTemplate.Resources[name].DeletionPolicy === 'Retain' &&
          armablePolicies.has(laterTemplate.Resources[name].Type)).sort()
        for (const name of deletePolicyLogicalIds) laterTemplate.Resources[name].DeletionPolicy = 'Delete'
        const unsupportedPolicy = Object.entries(laterTemplate.Resources).some(([, resource]) =>
          ['Snapshot', 'RetainExceptOnCreate'].includes(resource.DeletionPolicy))
        if (unsupportedPolicy) block(id, 'STACK_RETAINED_RESOURCE_POLICY_UNCONFIRMED')
        detach = put({ kind: 'stack-change', region: regionOf(id), physicalId: id,
          ownership: 'shared-association', action: 'remove-from-stack',
          evidence: ['cfn-original:' + hash(stack.template), 'stack-physical-bindings:' + hash(stack.bindings),
            'managed-rds-retain-before-direct-delete:' + hash(rdsStageMembers),
            ...(networkFirst ? ['service-network-release-before-stack-exit'] : [])],
          consumers: importConsumerIds,
          data: { stackId: id, templateSha256: hash(stack.template), roleArn: stack.live.RoleARN ?? null,
            resourceBindings: stack.bindings, importConsumerIds, removeLogicalIds: removals,
            retainLogicalIds: rdsStageMembers.slice().sort(), deletePolicyLogicalIds, removeOutputNames: outputRemovals,
            targetTemplateSha256: hash(laterTemplate), outputExports: outputRemovals.flatMap(name =>
              (stack.live.Outputs ?? []).filter(row => row.OutputKey === name && row.ExportName).map(row => row.ExportName)),
          },
        })
        earlyStages.set(id, detach)
      }
      const mixedTarget = mixed ? outputOnly?.target ?? structuredClone(stack.template) : null
      if (mixedTarget) {
        for (const name of logicalIds) {
          if (['Retain', 'RetainExceptOnCreate', 'Snapshot'].includes(mixedTarget.Resources[name].DeletionPolicy)) {
            block(id, 'MIXED_STACK_MEMBER_RETAINED_OR_SNAPSHOT_POLICY')
          }
          delete mixedTarget.Resources[name]
        }
        if (!outputOnly) for (const name of removeOutputNames) delete mixedTarget.Outputs[name]
      }
      const object = put({ kind: mixed ? 'stack-change' : 'stack', region: regionOf(id), physicalId: id,
        ownership: mixed ? 'shared-association' : 'exclusive', action: mixed ? 'remove-from-stack' : 'delete',
        evidence: ['cfn-original:' + hash(stack.template), 'stack-physical-bindings:' + hash(stack.bindings),
          ...(stack.claim ? ['reviewed-ownership:' + stack.claim.evidenceSha256] : ['root-stack:' + platformStackId])],
        consumers: importConsumerIds,
        data: { stackId: id, templateSha256: hash(laterTemplate), roleArn: stack.live.RoleARN ?? null,
          resourceBindings: laterBindings, importConsumerIds, removeLogicalIds: mixed ? logicalIds.slice().sort() : undefined,
          removeOutputNames: mixed ? removeOutputNames : undefined, outputsSha256: hash(outputMap(stack.live.Outputs)),
          ...(outputOnly && { detachImports: outputOnly.detach }),
          originalTemplateSha256: detach ? hash(stack.template) : undefined,
          targetTemplateSha256: mixed ? hash(mixedTarget) : undefined,
          predecessorStackChangeId: detach?.id,
          ...(stack.materialPartial && { materialPartial: true }),
          ...(stack.claim?.disableTerminationProtection && { disableTerminationProtection: true }),
        },
      })
      dependencyStacks.set(id, object)
    }
    for (const [id, row] of dependencyStacks) {
      row.after.push(...row.consumers.map(consumer => dependencyStacks.get(consumer)?.id).filter(Boolean))
      row.after.push(...(stacks.get(id).claim?.afterStacks ?? []).map(physicalId => key({
        kind: 'stack', region: regionOf(physicalId), physicalId,
      })))
      const early = earlyStages.get(id)
      if (early) {
        early.after.push(...row.after)
        row.after.push(early.id)
      }
      // Nested stacks are driven by CloudFormation through the parent's immutable member.
      const parent = stacks.get(id).live.ParentId
      if (parent && dependencyStacks.has(parent)) {
        row.action = 'stack-member'
        row.after.push(dependencyStacks.get(parent).id)
        row.data.stackId = parent
        row.data.logicalId = Object.keys(stacks.get(parent).bindings).find(name => stacks.get(parent).bindings[name].physicalId === id)
        row.data.resourceType = 'AWS::CloudFormation::Stack'
      }
      row.after = uniq(row.after).sort()
    }

    for (const spec of [...linked.values()]) {
      if (resourceKinds[spec.resourceType] === undefined && spec.resourceType === 'AWS::CloudFormation::Stack' &&
        dependencyStacks.has(spec.physicalId)) continue
      const parent = dependencyStacks.get(spec.stackId)
      if (!parent) continue
      const early = earlyStages.get(spec.stackId)
      const prior = previous.get(key(spec))
      const removedEarlier = early?.data.removeLogicalIds.includes(spec.logicalId)
      const armEarlier = early?.data.deletePolicyLogicalIds.includes(spec.logicalId)
      const actual = observed.get(key(spec))
      const dns = recordZones.get(key(spec))
      const securityRule = ['security-group-ingress', 'security-group-egress'].includes(spec.kind) &&
        observed.get(key({ ...spec, kind: 'security-group-rule' }))
      const alias = actual ?? (dns && observed.get(key({ kind: 'dns-record', region: globalRegion, physicalId: dns.recordId }))) ??
        (securityRule || undefined) ??
        findAlias(observed, spec)
      if (excluded(spec) || (alias && excluded(alias))) {
        block(key(spec), 'EXCLUDED_RESOURCE_INCLUDED_IN_STACK_DELETION')
        continue
      }
      if (scoped && [assets.get(key(spec)), alias && assets.get(key(alias))].some(item => item?.action === 'retain')) {
        block(key(spec), 'RETAINED_RESOURCE_INCLUDED_IN_STACK_DELETION')
        continue
      }
      if (containers.has(key(spec)) || (alias && containers.has(key(alias)))) {
        block(key(spec), 'SHARED_CONTAINER_INCLUDED_IN_STACK_DELETION')
        continue
      }
      const rds = spec.kind === 'rds-instance'
      const retained = ['Retain', 'RetainExceptOnCreate', 'Snapshot'].includes(spec.retentionPolicy)
      const data = alias ? { ...nativeData(spec.kind, alias.row), bucketRegion: bucketRegions.get(key(alias)) } : {}
      const wholeInstance = rds && settings.developmentRdsDeletion === 'aws-only/v1'
      if (wholeInstance) {
        delete data.host
        delete data.port
        delete data.engineVersion
      }
      if (!alias && ['ecs-cluster', 'ecs-service', 'listener-rule', 'iam-role', 'rds-instance', 'bucket', 'hosted-zone',
        'load-balancer', 'dns-record', 'distribution', 'origin-access-control', 'cloudfront-function'].includes(spec.kind)) {
        block(key(spec), 'STACK_PHYSICAL_SERVICE_READBACK_UNCONFIRMED')
      }
      if (alias) linked.set(key(alias), spec)
      const member = put({ kind: spec.kind, region: spec.region, physicalId: spec.physicalId,
        ownership: 'exclusive', action: rds || (retained && !armEarlier) ? 'delete' : 'stack-member',
        evidence: ['stack-member:' + hash([spec.stackId, spec.logicalId, spec.physicalId]),
          ...(alias ? ['physical-observation:' + (wholeInstance ? hash({ kind: spec.kind, physicalId: spec.physicalId, data: compact(data) }) :
            identitySha256(spec.kind, spec.physicalId, alias.row))] : [])],
        after: removedEarlier ? [early.id] : [parent.id],
        data: { stackId: spec.stackId, logicalId: spec.logicalId, resourceType: spec.resourceType,
          ...(stacks.get(spec.stackId)?.materialPartial && { materialPartial: true }),
          deletionPolicy: armEarlier ? 'Delete' : prior?.data.deletionPolicy ?? spec.retentionPolicy ??
            (['rds-instance', 'rds-cluster'].includes(spec.kind) ? undefined : 'Delete'), ...data,
          ...(rds ? databaseData(key(spec), alias) : {}) },
        observation: alias ? observation(spec.kind, alias.row) : {},
      })
      if (rds && removedEarlier) parent.after.push(member.id)
      if (spec.kind === 'rds-cluster') block(member.id, 'LEGACY_CLUSTER_DATABASE_DISPOSITION_UNCONFIRMED')
      if (spec.kind === 'ecs-cluster' && member.action === 'stack-member') {
        for (const [exporterId, exporter] of dependencyStacks) if (exporter.consumers.includes(spec.stackId)) {
          exporter.after.push(member.id)
          earlyStages.get(exporterId)?.after.push(member.id)
        }
      }
    }

    const associatedSnapshots = new Map()
    for (const item of previousObjects) if (item.kind === 'rds-snapshot' && item.data.snapshotArn) {
      const owner = databaseResources.get(item.data.sourceDatabaseResourceId ?? item.data.dbiResourceId)
      if (owner) associatedSnapshots.set(item.data.snapshotArn, owner)
    }
    const copies = [...observed.values()].filter(item => item.kind === 'rds-snapshot')
    let expanded = true
    while (expanded) {
      expanded = false
      for (const { row } of copies) {
        const owner = databaseResources.get(row.DbiResourceId) ?? associatedSnapshots.get(row.SourceDBSnapshotIdentifier)
        if (owner && present(row.DBSnapshotArn) && !associatedSnapshots.has(row.DBSnapshotArn)) {
          associatedSnapshots.set(row.DBSnapshotArn, owner)
          expanded = true
        }
      }
    }
    for (const item of observed.values()) {
      const id = key(item)
      const { row, kind, physicalId, region } = item
      const hold = reviewedHolds.get(id)
      if (hold?.identitySha256) {
        const identity = kind === 'iam-policy' ? hash({ kind, physicalId, data: { policyArn: row.Arn, policyId: row.PolicyId } }) :
          identitySha256(kind, physicalId, row)
        if (identity !== hold.identitySha256) block(id, 'REVIEWED_RETAINED_IDENTITY_CHANGED')
      }
      if (excluded(item) || linked.has(id) || findLinkedAlias(linked, item)) continue
      const claim = assets.get(id)
      const prior = previous.get(id)
      const tags = tagValues(row)
      const resourceOwner = tags['aws:cloudformation:stack-id']
      const tagsClaimPlatform = present(resourceOwner) && (resourceOwner === platformStackId || stackClaims.has(resourceOwner))
      const ownDatabase = databaseResources.get(row.DbiResourceId) ??
        [...databaseResources.values()].find(db => [row.ResourceArn, row.DBInstanceArn].includes(db.resourceArn)) ??
        associatedSnapshots.get(row.DBSnapshotArn)
      const related = findDedicatedParent(objects, item)
      if (containers.has(id) && !claim) continue
      if (kind === 'kms-key' && row.KeyManager === 'AWS' && relatedKeys.includes(physicalId)) {
        put({ kind, region, physicalId, ownership: 'provider-history', action: 'history',
          evidence: ['rds-storage-provider-managed-key:' + physicalId], data: nativeData(kind, row),
        })
        continue
      }
      if (kind === 'rds-instance' && prior?.data.stackId && prior.data.dbiResourceId === row.DbiResourceId &&
          prior.data.resourceArn === row.DBInstanceArn && (prior.data.wholeInstance === true || prior.data.host === row.Endpoint?.Address)) {
        databaseData(id, item)
        put({ ...prior, observation: observation(kind, row) })
        const parent = dependencyStacks.get(prior.data.stackId)
        if (parent) parent.after.push(prior.id)
        continue
      }
      if (claim) {
        const observedSha256 = identitySha256(kind, physicalId, row)
        if (claim.identitySha256 !== observedSha256) {
          block(id, 'REVIEWED_ASSET_PHYSICAL_IDENTITY_CHANGED')
          continue
        }
        put({ kind, region, physicalId, ownership: claim.ownership, action: claim.action, evidence: [
          'reviewed-ownership:' + claim.evidenceSha256, 'physical-observation:' + claim.identitySha256],
        consumers: claim.consumers, after: claim.after, data: { ...claim.data, ...nativeData(kind, row),
          ...(kind === 'bucket' ? { bucketRegion: bucketRegions.get(id) } : {}),
          ...(kind === 'rds-instance' ? databaseData(id, item) : {}) },
        observation: { ...observation(kind, row), ...verifiedLocks.get(id) } })
        if (mutable.has(claim.action) && claim.consumers.some(value => !claim.after?.includes(value))) {
          block(id, 'EXTERNAL_ASSET_CONSUMER')
        }
        continue
      }
      if (ownDatabase && ['rds-snapshot', 'rds-automated-backup', 'backup-recovery-point'].includes(kind)) {
        if (prior?.data.prospective && prior.data.dbiResourceId === ownDatabase.dbiResourceId &&
            prior.data.snapshotArn === row.DBSnapshotArn && row.Status !== 'deleted') {
          put({ ...prior, observation: { status: row.Status } })
          continue
        }
        if (ownDatabase.snapshotDisposition === 'retain' && physicalId === ownDatabase.finalSnapshotIdentifier) {
          block(id, 'FINAL_SNAPSHOT_IDENTIFIER_ALREADY_IN_USE')
        }
        const retain = (kind === 'rds-snapshot' && ownDatabase.snapshotDisposition === 'retain' &&
          physicalId === ownDatabase.finalSnapshotIdentifier) ||
          ((kind === 'rds-automated-backup' || row.SnapshotType === 'automated') && ownDatabase.deleteAutomatedBackups === false)
        const action = retain ? 'retain' : kind === 'rds-snapshot' && row.SnapshotType === 'automated' ? 'stack-member' : 'delete'
        put({ kind, region, physicalId, ownership: 'exclusive', action,
          evidence: ['pinned-rds-resource:' + ownDatabase.dbiResourceId, 'physical-observation:' + identitySha256(kind, physicalId, row)],
          after: [...objects.values()].filter(candidate => candidate.kind === 'rds-instance' &&
            candidate.data.dbiResourceId === ownDatabase.dbiResourceId).map(candidate => candidate.id),
          data: { ...nativeData(kind, row), sourceDatabaseResourceId: ownDatabase.dbiResourceId },
          observation: observation(kind, row),
        })
        continue
      }
      if (kind === 'secret') {
        const owner = [...objects.values()].find(candidate => candidate.kind === 'rds-instance' &&
          candidate.data.masterSecretArn === physicalId)
        if (owner || (prior?.data.managedByRds && previousObjects.some(candidate => candidate.id === prior.data.managedByRds &&
          candidate.data.masterSecretArn === physicalId))) {
          put({ kind, region, physicalId, ownership: 'exclusive', action: 'stack-member',
            evidence: ['rds-managed-master-secret:' + (owner?.id ?? prior.data.managedByRds)],
            after: owner ? [owner.id] : [], data: { ...nativeData(kind, row), managedByRds: owner?.id ?? prior.data.managedByRds },
            observation: observation(kind, row),
          })
          continue
        }
      }
      if (kind === 'ddb-backup') {
        const candidates = [...objects.values(), ...previousObjects].filter(candidate => candidate.kind === 'ddb-table' &&
          candidate.region === region && candidate.data.tableArn === row.TableArn && candidate.data.tableId === row.TableId)
        if (candidates.length) {
          const table = candidates[0]
          put({ kind, region, physicalId, ownership: 'exclusive', action: 'delete',
            evidence: ['exact-ddb-source-table:' + table.id, 'physical-observation:' + identitySha256(kind, physicalId, row)],
            after: [table.id], data: nativeData(kind, row),
          })
          continue
        }
      }
      if (kind === 'ecs-task') {
        const service = [...objects.values()].find(candidate => candidate.kind === 'ecs-service' &&
          candidate.data.clusterArn === row.clusterArn && candidate.data.taskDefinitionArn === row.taskDefinitionArn &&
          row.group === 'service:' + candidate.data.serviceName)
        if (service) {
          put({ kind, region, physicalId, ownership: 'exclusive', action: 'stack-member',
            evidence: ['ecs-service-group-and-task-definition:' + service.id],
            after: [service.id], data: nativeData(kind, row), observation: { lastStatus: row.lastStatus },
          })
          continue
        }
      }
      if (kind === 'security-group-rule' || kind === 'route-association') {
        const parentKind = kind === 'security-group-rule' ? 'security-group' : 'route-table'
        const parentId = kind === 'security-group-rule' ? row.GroupId : row.RouteTableId
        const parent = objects.get(key({ kind: parentKind, region, physicalId: parentId }))
        if (parent?.ownership === 'exclusive' && parent.action === 'stack-member') {
          put({ kind, region, physicalId, ownership: 'exclusive', action: 'stack-member',
            evidence: ['exclusive-network-container:' + parent.id], after: [parent.id], data: nativeData(kind, row),
          })
          continue
        }
      }
      if (related && ['bucket-object', 'bucket-upload', 'ecr-image', 'dns-record'].includes(kind)) {
        const child = put({ kind, region, physicalId, ownership: 'exclusive', action: 'delete',
          evidence: ['exclusive-container:' + related.id, 'physical-observation:' + identitySha256(kind, physicalId, row)],
          data: nativeData(kind, row), observation: verifiedLocks.get(id),
        })
        if (related.action === 'stack-member') {
          const parent = dependencyStacks.get(related.data.stackId)
          parent.after.push(child.id)
        } else {
          related.after.push(child.id)
        }
        continue
      }
      if (kind === 'network-interface' && settings.developmentRdsDeletion === 'aws-only/v1') {
        const identity = managedInterfaceIdentity(row)
        const owned = [...objects.values()].filter(candidate => candidate.ownership === 'exclusive' && candidate.action !== 'retain' && candidate.data?.stackId)
        const groups = new Set(owned.filter(candidate => candidate.kind === 'security-group').map(candidate => candidate.physicalId))
        const subnets = new Set(owned.filter(candidate => candidate.kind === 'subnet').map(candidate => candidate.physicalId))
        const sameNetwork = (vpc, subnetIds, groupIds) => vpc === row.VpcId && subnetIds.includes(row.SubnetId) &&
          identity.groupIds.length > 0 && identity.groupIds.every(id => groupIds.includes(id))
        const live = [...observed.values()]
        let service
        if (prior?.data?.providerRelease && matchesManagedInterfaceIdentity(row, prior.data.providerRelease.identity)) {
          put({ ...prior, after: prior.after.filter(id => objects.has(id)) })
          service = objects.get(prior.data.providerRelease.serviceId)
        } else if (identity.ownerId === scope.account && subnets.has(row.SubnetId) && identity.groupIds.length && identity.groupIds.every(id => groups.has(id))) {
          const alb = live.find(candidate => candidate.kind === 'load-balancer' && row.RequesterManaged === true &&
            row.Description === 'ELB ' + candidate.row.LoadBalancerArn.split(':loadbalancer/')[1] &&
            sameNetwork(candidate.row.VpcId, (candidate.row.AvailabilityZones ?? []).map(zone => zone.SubnetId), candidate.row.SecurityGroups ?? []))
          if (alb) service = owned.find(candidate => candidate.kind === 'load-balancer' && candidate.physicalId === alb.physicalId)
          if (!service && row.RequesterManaged === true && /^RDSNetworkInterface$/.test(row.Description ?? '')) {
            const candidates = await read(id + '/rds-consumers', () => pages(request, 'rds', 'describe-db-instances', {}, 'DBInstances',
              { output: 'Marker', region, requireArray: true }))
            const matches = candidates?.filter(db => sameNetwork(db.DBSubnetGroup?.VpcId,
              (db.DBSubnetGroup?.Subnets ?? []).map(subnet => subnet.SubnetIdentifier),
              (db.VpcSecurityGroups ?? []).map(group => group.VpcSecurityGroupId))) ?? []
            if (matches.length === 1) service = owned.find(candidate => candidate.kind === 'rds-instance' &&
              candidate.data.dbiResourceId === matches[0].DbiResourceId && candidate.data.resourceArn === matches[0].DBInstanceArn)
          }
          if (!service) {
            const task = live.find(candidate => candidate.kind === 'ecs-task' && candidate.row.attachments?.some(attachment =>
              attachment.type === 'ElasticNetworkInterface' && attachment.details?.some(detail => detail.name === 'networkInterfaceId' && detail.value === physicalId)))
            if (task) service = owned.find(candidate => candidate.kind === 'ecs-service' &&
              candidate.data.clusterArn === task.row.clusterArn && candidate.data.taskDefinitionArn === task.row.taskDefinitionArn &&
              task.row.group === 'service:' + candidate.data.serviceName)
          }
          if (service) put({ kind, region, physicalId, ownership: 'exclusive', action: 'stack-member',
            evidence: ['provider-service-interface:' + service.id, 'physical-interface:' + hash(identity)], after: [service.id],
            data: { ...nativeData(kind, row), providerRelease: { serviceId: service.id, identity } } })
        }
        if (objects.has(id)) {
          // RDS and Web resources can be removed before the remaining stack.
          // Require their ENIs to disappear before CloudFormation deletes the subnets/groups.
          const parent = service && dependencyStacks.get(service.data.stackId)
          if (parent && (service.kind === 'rds-instance' || service.after.some(dependency => objects.get(dependency)?.kind === 'stack-change'))) parent.after.push(id)
          continue
        }
        if (prior || subnets.has(row.SubnetId) || identity.groupIds.some(group => groups.has(group))) {
          block(id, 'EXTERNAL_OR_UNVERIFIED_NETWORK_INTERFACE')
          continue
        }
      }
      if (kind === 'network-interface' && settings.developmentRdsDeletion !== 'aws-only/v1' && row.RequesterManaged &&
        (linkedPhysicalIds('vpc').has(row.VpcId) || row.Groups?.some(group => linkedPhysicalIds('security-group').has(group.GroupId)))) {
        const relatedGroups = [...objects.values()].filter(item => item.kind === 'security-group' &&
          row.Groups?.some(group => group.GroupId === item.physicalId))
        if (relatedGroups.length) {
          put({ kind, region, physicalId, ownership: 'exclusive', action: 'stack-member',
            evidence: relatedGroups.map(group => 'provider-managed-security-group:' + group.id),
            after: relatedGroups.map(group => group.id), data: nativeData(kind, row),
          })
          continue
        }
      }
      if (isPotentiallyOwned(item, hints, linkedPhysicalIds, related, tagsClaimPlatform) || prior) {
        block(id, 'DISCOVERED_ASSET_OWNERSHIP_OR_CONSUMERS_UNCONFIRMED')
      }
    }
    for (const database of databaseResources.values()) if (database.snapshotDisposition === 'retain' && database.finalSnapshotIdentifier) {
      const region = database.resourceArn?.split(':')[3]
      const subject = { kind: 'rds-snapshot', region, physicalId: database.finalSnapshotIdentifier }
      if (!objects.has(key(subject))) put({ ...subject, ownership: 'exclusive', action: 'retain',
        evidence: ['pinned-rds-resource:' + database.dbiResourceId, 'approved-final-backup-policy'],
        after: [...objects.values()].filter(candidate => candidate.kind === 'rds-instance' &&
          candidate.data.dbiResourceId === database.dbiResourceId).map(candidate => candidate.id),
        data: { dbiResourceId: database.dbiResourceId, dbInstanceIdentifier: database.instanceIdentifier,
          snapshotArn: `arn:aws:rds:${region}:${scope.account}:snapshot:${database.finalSnapshotIdentifier}`, prospective: true },
        observation: { status: 'not-created' },
      })
    }

    for (const [id, asset] of assets) if (!observed.has(id) && !previous.has(id) &&
      (!scoped || asset.action === 'retain' || !exactAbsences.has(id))) {
      block(id, 'REVIEWED_EXTERNAL_ASSET_NOT_READ_BACK')
    }
    for (const [id, spec] of bucketGuards) {
      const bucket = objects.get(id)
      if (!bucket || bucket.ownership !== 'exclusive') continue
      const guard = put(spec)
      const driver = bucket.action === 'stack-member' ? dependencyStacks.get(bucket.data.stackId) : bucket
      driver.after.push(guard.id)
      for (const child of objects.values()) {
        if (['bucket-object', 'bucket-upload'].includes(child.kind) && child.data.bucket === bucket.physicalId) child.after.push(guard.id)
      }
    }
    const distributions = [...observed.values()].filter(item => item.kind === 'distribution')
    const removalDriver = item => item.action === 'stack-member' ? objects.get(item.after[0]) : item
    for (const item of objects.values()) {
      if (!distributionDependencies.has(item.kind) || item.action === 'retain') continue
      for (const distribution of distributions) {
        if (!distributionUsesResource(distribution.row, item)) continue
        const consumer = objects.get(key(distribution))
        if (consumer?.ownership !== 'exclusive' || consumer.action === 'retain') {
          block(item.id, item.kind === 'bucket' ? 'EXTERNAL_DISTRIBUTION_USES_BUCKET' : 'EXTERNAL_DISTRIBUTION_USES_MEDIA_RESOURCE')
          continue
        }
        const driver = removalDriver(item)
        const consumerDriver = removalDriver(consumer)
        if (driver && consumerDriver && driver.id !== consumerDriver.id && driver.id !== consumer.id) {
          driver.after.push(consumer.id)
        }
      }
    }
    for (const object of objects.values()) {
      object.after = uniq(object.after).sort()
      if (object.kind === 'rds-instance') {
        object.after.push(...[...objects.values()].filter(item => ['ecs-service', 'ecs-task', 'event-rule', 'schedule'].includes(item.kind) &&
          item.action !== 'stack-member' && mutable.has(item.action)).map(item => item.id))
        object.after = uniq(object.after).sort()
      }
      const unresolved = object.after.filter(id => !objects.has(id))
      if (unresolved.some(id => !previousObjects.some(item => item.id === id))) {
        block(object.id, 'ASSET_DEPENDENCY_NOT_IN_INVENTORY')
      }
      object.after = object.after.filter(id => objects.has(id))
    }
    const backupObjects = sort([...objects.values()].filter(item => ['rds-snapshot', 'rds-automated-backup',
      'backup-recovery-point', 'ddb-backup'].includes(item.kind)))
    const backups = backupObjects.map(item => ({ id: item.id, action: item.action, possibleStorageCost: item.action === 'retain' }))
    for (const database of databaseResources.values()) {
      const matching = backupObjects.filter(item => item.data.dbiResourceId === database.dbiResourceId ||
        item.data.sourceDatabaseResourceId === database.dbiResourceId || item.data.resourceArn === database.resourceArn)
      const retained = matching.filter(item => item.action === 'retain')
      if (database.deleteAutomatedBackups === false && !retained.some(item => item.kind === 'rds-automated-backup')) {
        block(database.dbiResourceId, 'RETAINED_AUTOMATED_BACKUP_NOT_BOUND')
      }
      database.lastRecoverableCopy = retained.length ? {
        disposition: 'retain', candidates: retained.map(item => item.id),
      } : { disposition: 'delete', existingCopies: matching.map(item => item.id) }
    }
    return { objects: sort([...objects.values()]), blockers: [...blockers.values()].sort((a, b) =>
      (a.id + a.code).localeCompare(b.id + b.code)), coverage: { regions, complete: blockers.size === 0,
      ...(scoped && { mode: 'scoped' }), ...(settings.exclusions && { exclusions }),
      checks: [...coverage.values()].sort((a, b) => a.id.localeCompare(b.id)) },
    dataImpact: { databases: [...databaseResources.values()].sort((a, b) => a.dbiResourceId.localeCompare(b.dbiResourceId)),
      backups, checkedNoKnownCopies: backups.length === 0 && blockers.size === 0 } }
  }
  return { inventory }
}

function stableRecordId(zoneId, record) {
  return [zoneId, record.Name, record.Type, record.SetIdentifier ?? ''].join('/')
}

function distributionUsesResource(distribution, item) {
  if (item.kind === 'cloudfront-function') {
    if (!present(item.data.functionArn)) return false
    const behaviors = [distribution.DefaultCacheBehavior, ...(distribution.CacheBehaviors?.Items ?? [])]
    return behaviors.some(behavior => behavior?.FunctionAssociations?.Items?.some(association =>
      association.FunctionARN === item.data.functionArn))
  }
  return (distribution.Origins?.Items ?? []).some(origin => {
    if (item.kind === 'origin-access-control') return origin.OriginAccessControlId === item.physicalId
    const bucket = item.physicalId
    const domain = origin.DomainName?.toLowerCase().replace(/\.$/, '')
    return domain?.startsWith(bucket + '.') && /^s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com(?:\.cn)?$/.test(domain.slice(bucket.length + 1))
  })
}

function findAlias(observed, spec) {
  if (spec.kind === 'cloudfront-function') {
    return [...observed.values()].find(item => item.kind === spec.kind && item.region === spec.region &&
      item.row.FunctionMetadata?.FunctionARN === spec.physicalId)
  }
  if (spec.kind === 'lambda-function' || spec.kind === 'event-rule' || spec.kind === 'ecs-cluster') {
    const candidates = [...observed.values()].filter(item => item.kind === spec.kind && item.region === spec.region &&
      item.physicalId.split('/').at(-1).split(':').at(-1) === spec.physicalId)
    if (candidates.length === 1) return candidates[0]
  }
  return undefined
}

function findLinkedAlias(linked, value) {
  return linked.has(key({ ...value, physicalId: value.physicalId.split('/').at(-1).split(':').at(-1) })) &&
    ['lambda-function', 'event-rule', 'ecs-cluster'].includes(value.kind)
}

function findDedicatedParent(objects, observation) {
  const row = observation.row
  const wanted = observation.kind.startsWith('bucket-') ? ['bucket', row.bucket] :
    observation.kind === 'ecr-image' ? ['ecr-repository', row.repositoryName] :
      observation.kind === 'dns-record' ? ['hosted-zone', row.zoneId] : null
  if (!wanted) return undefined
  const [kind, physicalId] = wanted
  const parent = objects.get(key({ kind, region: regionFor(kind, observation.region), physicalId }))
  return parent?.ownership === 'exclusive' && parent.action !== 'retain' ? parent : undefined
}

function isPotentiallyOwned(observation, hints, linkedIds, related, tagsClaimPlatform) {
  const { row, kind, physicalId } = observation
  if (tagsClaimPlatform || related || nameMatches(physicalId, hints) ||
    Object.values(tagValues(row)).some(value => nameMatches(value, hints))) return true
  if (kind === 'listener' || kind === 'listener-rule') return linkedIds('load-balancer').has(row.LoadBalancerArn ?? row.loadBalancerArn)
  if (kind === 'ecs-service' || kind === 'ecs-task') return linkedIds('ecs-cluster').has(row.clusterArn)
  if (['subnet', 'route-table', 'security-group', 'vpc-endpoint', 'nat-gateway'].includes(kind)) return linkedIds('vpc').has(row.VpcId)
  if (kind === 'security-group-rule') return linkedIds('security-group').has(row.GroupId)
  if (kind === 'ddb-backup') return linkedIds('ddb-table').has(row.TableName)
  return false
}
