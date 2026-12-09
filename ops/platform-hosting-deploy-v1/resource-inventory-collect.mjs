import { errorCode, requireState } from './permanent-cli.mjs'

const globalRegion = 'us-east-1'
const globalLabel = '全局'
const time = () => new Date().toISOString()
const regionalName = /^[a-z]{2}(?:-[a-z]+)+-\d+$/
const at = (row, path) => path.split('.').reduce((value, key) => value?.[key], row)
const nameTag = row => {
  const tags = row.Tags ?? row.TagList ?? row.tags
  if (!Array.isArray(tags)) return tags?.Name
  const tag = tags.find(item => (item.Key ?? item.key) === 'Name')
  return tag?.Value ?? tag?.value
}

// Only the listed metadata is persisted. Resource results that contain settings, trust or records are projected in memory.
const regional = [
  ['CloudFormation 栈', 'cloudformation', 'list-stacks', 'StackSummaries', 'StackName', 'StackId StackStatus CreationTime LastUpdatedTime'],
  ['EC2 实例', 'ec2', 'describe-instances', 'Reservations', 'InstanceId', 'State.Name InstanceType VpcId SubnetId PublicIpAddress PrivateIpAddress LaunchTime'],
  ['EC2 镜像', 'ec2', 'describe-images', 'Images', 'ImageId', 'Name State CreationDate', { Owners: ['self'] }],
  ['EBS 卷', 'ec2', 'describe-volumes', 'Volumes', 'VolumeId', 'State VolumeType Size AvailabilityZone SnapshotId Attachments.0.InstanceId'],
  ['EBS 快照', 'ec2', 'describe-snapshots', 'Snapshots', 'SnapshotId', 'State VolumeId VolumeSize StartTime', { OwnerIds: ['self'] }],
  ['VPC', 'ec2', 'describe-vpcs', 'Vpcs', 'VpcId', 'IsDefault State CidrBlock'],
  ['子网', 'ec2', 'describe-subnets', 'Subnets', 'SubnetId', 'VpcId DefaultForAz MapPublicIpOnLaunch AvailabilityZone CidrBlock'],
  ['安全组', 'ec2', 'describe-security-groups', 'SecurityGroups', 'GroupId', 'GroupName VpcId OwnerId'],
  ['路由表', 'ec2', 'describe-route-tables', 'RouteTables', 'RouteTableId', 'VpcId'],
  ['网络 ACL', 'ec2', 'describe-network-acls', 'NetworkAcls', 'NetworkAclId', 'VpcId IsDefault'],
  ['互联网网关', 'ec2', 'describe-internet-gateways', 'InternetGateways', 'InternetGatewayId', 'Attachments.0.VpcId'],
  ['出站 IPv6 网关', 'ec2', 'describe-egress-only-internet-gateways', 'EgressOnlyInternetGateways', 'EgressOnlyInternetGatewayId', 'Attachments.0.VpcId'],
  ['NAT 网关', 'ec2', 'describe-nat-gateways', 'NatGateways', 'NatGatewayId', 'State VpcId SubnetId'],
  ['VPC 端点', 'ec2', 'describe-vpc-endpoints', 'VpcEndpoints', 'VpcEndpointId', 'VpcEndpointType VpcId ServiceName State'],
  ['弹性 IP', 'ec2', 'describe-addresses', 'Addresses', 'AllocationId', 'PublicIp AssociationId NetworkInterfaceId InstanceId'],
  ['网络接口', 'ec2', 'describe-network-interfaces', 'NetworkInterfaces', 'NetworkInterfaceId', 'Status InterfaceType VpcId SubnetId RequesterManaged Association.PublicIp Attachment.InstanceId'],
  ['VPC 对等连接', 'ec2', 'describe-vpc-peering-connections', 'VpcPeeringConnections', 'VpcPeeringConnectionId', 'Status.Code RequesterVpcInfo.VpcId AccepterVpcInfo.VpcId'],
  ['Transit Gateway', 'ec2', 'describe-transit-gateways', 'TransitGateways', 'TransitGatewayId', 'State'],
  ['VPN 连接', 'ec2', 'describe-vpn-connections', 'VpnConnections', 'VpnConnectionId', 'State Type VpnGatewayId TransitGatewayId'],
  ['VPC 流日志', 'ec2', 'describe-flow-logs', 'FlowLogs', 'FlowLogId', 'ResourceId FlowLogStatus LogDestinationType'],
  ['Auto Scaling 组', 'autoscaling', 'describe-auto-scaling-groups', 'AutoScalingGroups', 'AutoScalingGroupName', 'MinSize DesiredCapacity MaxSize'],
  ['ECS 集群', 'ecs', 'list-clusters', 'clusterArns'],
  ['ECS 任务定义', 'ecs', 'list-task-definitions', 'taskDefinitionArns', '', '', { status: 'ACTIVE' }],
  ['ECS 任务定义', 'ecs', 'list-task-definitions', 'taskDefinitionArns', '', '', { status: 'INACTIVE' }],
  ['ECS 任务定义', 'ecs', 'list-task-definitions', 'taskDefinitionArns', '', '', { status: 'DELETE_IN_PROGRESS' }],
  ['EKS 集群', 'eks', 'list-clusters', 'clusters'],
  ['负载均衡器', 'elbv2', 'describe-load-balancers', 'LoadBalancers', 'LoadBalancerName', 'LoadBalancerArn State.Code Type Scheme VpcId DNSName'],
  ['目标组', 'elbv2', 'describe-target-groups', 'TargetGroups', 'TargetGroupName', 'TargetGroupArn VpcId Port Protocol TargetType LoadBalancerArns'],
  ['ALB 信任库', 'elbv2', 'describe-trust-stores', 'TrustStores', 'Name', 'TrustStoreArn Status NumberOfCaCertificates'],
  ['经典负载均衡器', 'elb', 'describe-load-balancers', 'LoadBalancerDescriptions', 'LoadBalancerName', 'Scheme VPCId DNSName'],
  ['RDS 实例', 'rds', 'describe-db-instances', 'DBInstances', 'DBInstanceIdentifier', 'DbiResourceId DBInstanceArn DBInstanceStatus DBInstanceClass Engine EngineVersion DBName AllocatedStorage DeletionProtection'],
  ['RDS 集群', 'rds', 'describe-db-clusters', 'DBClusters', 'DBClusterIdentifier', 'Status Engine EngineVersion DBClusterArn DeletionProtection'],
  ['RDS 实例快照', 'rds', 'describe-db-snapshots', 'DBSnapshots', 'DBSnapshotIdentifier', 'DBInstanceIdentifier DBSnapshotArn Status SnapshotType Engine SnapshotCreateTime AllocatedStorage'],
  ['RDS 集群快照', 'rds', 'describe-db-cluster-snapshots', 'DBClusterSnapshots', 'DBClusterSnapshotIdentifier', 'DBClusterIdentifier DBClusterSnapshotArn Status SnapshotType Engine SnapshotCreateTime AllocatedStorage'],
  ['RDS 自动备份', 'rds', 'describe-db-instance-automated-backups', 'DBInstanceAutomatedBackups', 'DBInstanceAutomatedBackupsArn', 'DBInstanceIdentifier DbiResourceId Status Engine AllocatedStorage RestoreWindow.LatestTime'],
  ['RDS 子网组', 'rds', 'describe-db-subnet-groups', 'DBSubnetGroups', 'DBSubnetGroupName', 'VpcId SubnetGroupStatus'],
  ['RDS 参数组', 'rds', 'describe-db-parameter-groups', 'DBParameterGroups', 'DBParameterGroupName', 'DBParameterGroupFamily'],
  ['RDS 集群参数组', 'rds', 'describe-db-cluster-parameter-groups', 'DBClusterParameterGroups', 'DBClusterParameterGroupName', 'DBParameterGroupFamily'],
  ['备份库', 'backup', 'list-backup-vaults', 'BackupVaultList', 'BackupVaultName', 'BackupVaultArn NumberOfRecoveryPoints Locked CreationDate'],
  ['备份计划', 'backup', 'list-backup-plans', 'BackupPlansList', 'BackupPlanName', 'BackupPlanId CreationDate LastExecutionDate'],
  ['ECR 仓库', 'ecr', 'describe-repositories', 'repositories', 'repositoryName', 'repositoryArn createdAt imageTagMutability'],
  ['DynamoDB 表', 'dynamodb', 'list-tables', 'TableNames'],
  ['DynamoDB 备份', 'dynamodb', 'list-backups', 'BackupSummaries', 'BackupArn', 'BackupName TableName BackupStatus BackupSizeBytes BackupCreationDateTime'],
  ['日志组', 'logs', 'describe-log-groups', 'logGroups', 'logGroupName', 'storedBytes retentionInDays creationTime logGroupClass'],
  ['Secret', 'secretsmanager', 'list-secrets', 'SecretList', 'Name', 'ARN DeletedDate LastChangedDate LastAccessedDate OwningService', { IncludePlannedDeletion: true }],
  ['KMS 密钥', 'kms', 'list-keys', 'Keys', 'KeyId', 'KeyArn'],
  ['KMS 别名', 'kms', 'list-aliases', 'Aliases', 'AliasName', 'TargetKeyId'],
  ['ACM 证书', 'acm', 'list-certificates', 'CertificateSummaryList', 'CertificateArn', 'DomainName Status InUse Type NotAfter',
    { Includes: { keyTypes: ['RSA_1024', 'RSA_2048', 'RSA_3072', 'RSA_4096', 'EC_prime256v1', 'EC_secp384r1', 'EC_secp521r1'] } }],
  ['Lambda 函数', 'lambda', 'list-functions', 'Functions', 'FunctionName', 'FunctionArn Runtime PackageType LastModified'],
  ['Lambda 事件映射', 'lambda', 'list-event-source-mappings', 'EventSourceMappings', 'UUID', 'EventSourceArn FunctionArn State'],
  ['事件总线', 'events', 'list-event-buses', 'EventBuses', 'Name', 'Arn'],
  ['事件规则', 'events', 'list-rules', 'Rules', 'Name', 'Arn EventBusName State ScheduleExpression'],
  ['定时任务组', 'scheduler', 'list-schedule-groups', 'ScheduleGroups', 'Name', 'Arn State'],
  ['定时任务', 'scheduler', 'list-schedules', 'Schedules', 'Name', 'Arn GroupName State Target.Arn'],
  ['SQS 队列', 'sqs', 'list-queues', 'QueueUrls', '', '', { MaxResults: 1000 }],
  ['SNS 主题', 'sns', 'list-topics', 'Topics', 'TopicArn'],
  ['Step Functions', 'stepfunctions', 'list-state-machines', 'stateMachines', 'name', 'stateMachineArn type'],
  ['REST API', 'apigateway', 'get-rest-apis', 'items', 'id', 'name createdDate'],
  ['HTTP/WebSocket API', 'apigatewayv2', 'get-apis', 'Items', 'ApiId', 'Name ProtocolType CreatedDate'],
  ['CloudWatch 告警', 'cloudwatch', 'describe-alarms', 'MetricAlarms', 'AlarmName', 'StateValue Namespace MetricName'],
  ['CloudWatch 仪表板', 'cloudwatch', 'list-dashboards', 'DashboardEntries', 'DashboardName', 'LastModified Size'],
  ['EFS 文件系统', 'efs', 'describe-file-systems', 'FileSystems', 'FileSystemId', 'Name LifeCycleState SizeInBytes.Value'],
  ['FSx 文件系统', 'fsx', 'describe-file-systems', 'FileSystems', 'FileSystemId', 'FileSystemType Lifecycle StorageCapacity VpcId'],
  ['ElastiCache 集群', 'elasticache', 'describe-cache-clusters', 'CacheClusters', 'CacheClusterId', 'CacheClusterStatus Engine CacheNodeType ReplicationGroupId'],
  ['ElastiCache Serverless', 'elasticache', 'describe-serverless-caches', 'ServerlessCaches', 'ServerlessCacheName', 'Status Engine'],
  ['OpenSearch 域', 'opensearch', 'list-domain-names', 'DomainNames', 'DomainName', 'EngineType'],
  ['Redshift 集群', 'redshift', 'describe-clusters', 'Clusters', 'ClusterIdentifier', 'ClusterStatus NodeType NumberOfNodes'],
  ['Redshift Serverless', 'redshift-serverless', 'list-workgroups', 'workgroups', 'workgroupName', 'status baseCapacity namespaceName'],
  ['AWS WAF 区域 ACL', 'wafv2', 'list-web-acls', 'WebACLs', 'Name', 'ARN Id', { Scope: 'REGIONAL' }],
  ['App Runner 服务', 'apprunner', 'list-services', 'ServiceSummaryList', 'ServiceName', 'ServiceArn Status'],
  ['Beanstalk 环境', 'elasticbeanstalk', 'describe-environments', 'Environments', 'EnvironmentName', 'EnvironmentId Status ApplicationName'],
  ['Amplify 应用', 'amplify', 'list-apps', 'apps', 'name', 'appId appArn platform'],
  ['CodeBuild 项目', 'codebuild', 'list-projects', 'projects'],
  ['Resource Explorer 索引', 'resource-explorer-2', 'get-index', '.', 'Arn', 'Type State'],
  ['带标签资源索引', 'resourcegroupstaggingapi', 'get-resources', 'ResourceTagMappingList', 'ResourceARN'],
]
const global = [
  ['S3 桶', 's3api', 'list-buckets', 'Buckets', 'Name', 'CreationDate BucketRegion', { MaxBuckets: 1000 }],
  ['CloudFront 分配', 'cloudfront', 'list-distributions', 'DistributionList.Items', 'Id', 'DomainName Status Enabled Aliases.Items Origins.Items', {}, true],
  ['CloudFront 源站控制', 'cloudfront', 'list-origin-access-controls', 'OriginAccessControlList.Items', 'Id', 'Name OriginAccessControlOriginType', {}, true],
  ['CloudFront 函数', 'cloudfront', 'list-functions', 'FunctionList.Items', 'Name', 'FunctionMetadata.FunctionARN Status', {}, true],
  ['Route 53 托管区', 'route53', 'list-hosted-zones', 'HostedZones', 'Id', 'Name Config.PrivateZone ResourceRecordSetCount'],
  ['注册域名', 'route53domains', 'list-domains', 'Domains', 'DomainName', 'AutoRenew Expiry'],
  ['IAM 角色', 'iam', 'list-roles', 'Roles', 'RoleName', 'Arn Path RoleId CreateDate'],
  ['IAM 客户托管策略', 'iam', 'list-policies', 'Policies', 'PolicyName', 'Arn PolicyId CreateDate DefaultVersionId AttachmentCount PermissionsBoundaryUsageCount', { Scope: 'Local' }],
  ['IAM 用户', 'iam', 'list-users', 'Users', 'UserName', 'Arn Path CreateDate'],
  ['IAM 实例配置', 'iam', 'list-instance-profiles', 'InstanceProfiles', 'InstanceProfileName', 'Arn Path'],
  ['IAM OIDC 提供者', 'iam', 'list-open-id-connect-providers', 'OpenIDConnectProviderList', 'Arn'],
  ['AWS WAF 全球 ACL', 'wafv2', 'list-web-acls', 'WebACLs', 'Name', 'ARN Id', { Scope: 'CLOUDFRONT' }],
]

const regionalExtensions = [
  ['API 自定义域名', 'apigatewayv2', 'get-domain-names', 'Items', 'DomainName',
    'DomainNameConfigurations.0.CertificateArn DomainNameConfigurations.0.ApiGatewayDomainName'],
  ['API VPC Link', 'apigatewayv2', 'get-vpc-links', 'Items', 'VpcLinkId', 'Name VpcLinkStatus SubnetIds SecurityGroupIds CreatedDate'],
  ['REST API 自定义域名', 'apigateway', 'get-domain-names', 'items', 'domainName', 'certificateArn regionalCertificateArn domainNameStatus'],
  ['REST API VPC Link', 'apigateway', 'get-vpc-links', 'items', 'id', 'name status targetArns'],
  ['参数存储', 'ssm', 'describe-parameters', 'Parameters', 'Name', 'Type Tier Version LastModifiedDate'],
  ['EC2 密钥对', 'ec2', 'describe-key-pairs', 'KeyPairs', 'KeyPairId', 'KeyName KeyType CreateTime', { IncludePublicKey: false }],
  ['S3 目录桶', 's3api', 'list-directory-buckets', 'Buckets', 'Name', 'CreationDate'],
  ['CloudWatch 复合告警', 'cloudwatch', 'describe-alarms', 'CompositeAlarms', 'AlarmName', 'StateValue', { AlarmTypes: ['CompositeAlarm'] }],
]

// AWS models usually use NextToken both ways. These operations use a different
// casing, marker name or compound continuation cursor.
function cursorFor(service, api, page) {
  const operation = service + ':' + api
  if (operation === 'route53:list-resource-record-sets') {
    if (page.IsTruncated === false) return undefined
    requireState(page.IsTruncated === true && nonempty(page.NextRecordName) && nonempty(page.NextRecordType), 'INVALID_INVENTORY_CURSOR')
    return { StartRecordName: page.NextRecordName, StartRecordType: page.NextRecordType,
      ...(page.NextRecordIdentifier !== undefined && { StartRecordIdentifier: page.NextRecordIdentifier }) }
  }

  const nested = {
    'cloudfront:list-distributions': 'DistributionList',
    'cloudfront:list-origin-access-controls': 'OriginAccessControlList',
    'cloudfront:list-functions': 'FunctionList',
  }[operation]
  let input = 'NextToken'
  let output = 'NextToken'
  let container = page
  let truncated
  if (nested) {
    container = page[nested]
    if (!container) return undefined
    input = 'Marker'
    output = 'NextMarker'
    truncated = container.IsTruncated
  } else if (['elbv2', 'elb', 'efs', 'lambda', 'route53'].includes(service)) {
    input = 'Marker'
    output = 'NextMarker'
    truncated = page.IsTruncated
  } else if (['iam', 'rds', 'redshift'].includes(service) || operation === 'elasticache:describe-cache-clusters') {
    input = output = 'Marker'
    truncated = page.IsTruncated
  } else if (service === 'kms' || service === 'route53domains') {
    input = 'Marker'
    output = service === 'kms' ? 'NextMarker' : 'NextPageMarker'
    truncated = page.Truncated
  } else if (service === 'wafv2') {
    input = output = 'NextMarker'
  } else if (service === 'apigateway') {
    input = output = 'position'
  } else if (service === 's3api') {
    input = output = 'ContinuationToken'
  } else if (service === 'resourcegroupstaggingapi') {
    input = output = 'PaginationToken'
  } else if (service === 'dynamodb') {
    const field = api === 'list-tables' ? 'TableName' : 'BackupArn'
    input = 'ExclusiveStart' + field
    output = 'LastEvaluated' + field
  } else if (['ecs', 'eks', 'ecr', 'ecr-public', 'logs', 'stepfunctions', 'redshift-serverless', 'amplify', 'codebuild'].includes(service)) {
    input = output = 'nextToken'
  }
  const token = container[output]
  if ([undefined, null, ''].includes(token)) {
    requireState(truncated !== true, 'MISSING_INVENTORY_CURSOR')
    return undefined
  }
  requireState(nonempty(token) && truncated !== false, 'INVALID_INVENTORY_CURSOR')
  return { [input]: token }
}

function nonempty(value) {
  return typeof value === 'string' && value.length > 0
}

async function parallel(jobs) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(jobs.length, 12) }, async () => {
    while (next < jobs.length) await jobs[next++]()
  }))
}

function record(region, kind, id, info = {}) {
  requireState(nonempty(id), 'INVALID_INVENTORY_RESOURCE_ID')
  return { region, kind, id, ...info }
}

function recordsFor(label, spec, rows, fields = {}) {
  const [kind, , , , id, fieldNames = '', input = {}] = spec
  return rows.filter(row =>
    (kind !== 'CloudFormation 栈' || row.StackStatus !== 'DELETE_COMPLETE') &&
    (kind !== '带标签资源索引' || !row.ResourceARN?.startsWith('arn:aws:payments:'))
  ).map(row => {
    const info = Object.fromEntries(fieldNames.split(' ').filter(Boolean).map(field => [field, at(row, field)]))
    if (kind !== '带标签资源索引') {
      const name = nameTag(row)
      if (nonempty(name)) info.displayName = name
    }
    if (kind === '路由表') info.main = row.Associations?.some(association => association.Main === true)
    if (kind === 'CloudFront 分配') info['Origins.Items'] = (info['Origins.Items'] ?? [])
      .map(origin => ({ domain: origin.DomainName, accessControl: origin.OriginAccessControlId }))
    if (kind === 'ECS 任务定义') info.status = input.status
    const physicalId = id ? at(row, id) : row
    // Names without a parent are not unique for rules or schedules.
    const identity = ['事件规则', '定时任务'].includes(kind) ? info.Arn : physicalId
    return record(label, kind, identity, { ...info, ...fields })
  })
}

function absenceCodes(code) {
  return [code, code.endsWith('Fault') ? code.slice(0, -5) : code + 'Fault']
}

export async function collectResourceInventory({ account, profile, principalArn, regions, request, now = time }) {
  requireState(/^\d{12}$/.test(account ?? '') && nonempty(profile) &&
    nonempty(principalArn) && typeof request === 'function' && Array.isArray(regions) && regions.length > 0 &&
    regions.every(region => regionalName.test(region)) && new Set(regions).size === regions.length,
  'INVALID_RESOURCE_INVENTORY_SCOPE')
  const configuredRegions = [...regions]
  const home = configuredRegions[0]
  const startedAt = now()
  const resources = []
  const checks = []
  let requests = 0

  async function check(label, endpoint, service, api, scope, input, collection, project, {
    emptyAllowed = false, absentCodes = [],
  } = {}) {
    let requestCount = 0
    try {
      const seen = new Set()
      const result = []
      let cursor
      do {
        requestCount++
        requests++
        const page = await request(service, api, { ...input, ...cursor }, endpoint)
        requireState(page && typeof page === 'object' && !Array.isArray(page), 'INVALID_INVENTORY_RESPONSE')
        if (!collection) {
          requireState(!cursorFor(service, api, page), 'UNEXPECTED_INVENTORY_CURSOR')
          result.push(page)
          break
        }
        const value = at(page, collection)
        const rows = emptyAllowed && value === undefined ? [] : value
        requireState(Array.isArray(rows), 'INVALID_INVENTORY_COLLECTION')
        result.push(...rows)
        cursor = cursorFor(service, api, page)
        if (cursor) {
          const fingerprint = JSON.stringify(cursor)
          requireState(seen.size < 1000 && !seen.has(fingerprint), 'REPEATED_INVENTORY_CURSOR')
          seen.add(fingerprint)
        }
      } while (cursor)
      const count = project(collection ? result : result[0])
      checks.push({ region: label, service, api, scope, state: 'ok', count, requests: requestCount })
    } catch (error) {
      const code = errorCode(error)
      checks.push({ region: label, service, api, scope, state: absentCodes.includes(code) ? 'absent' : 'unconfirmed',
        code, requests: requestCount })
    }
  }

  function scan(label, endpoint, spec, fields = {}, scope = '') {
    const [kind, service, api, path, , , input = {}, allowMissing = false] = spec
    const emptyAllowed = allowMissing || ['SQS 队列', 'DynamoDB 备份', 'IAM OIDC 提供者'].includes(kind)
    return () => check(label, endpoint, service, api, scope, input, path === '.' ? null : path, result => {
      let rows = path === '.' ? [result] : result
      if (kind === 'EC2 实例') rows = rows.flatMap(row => row.Instances ?? [])
      const selected = recordsFor(label, spec, rows, fields)
      resources.push(...selected)
      return selected.length
    }, { emptyAllowed })
  }

  function enrich(row, service, api, input, project, endpoint = row.region) {
    return () => check(row.region, endpoint, service, api, row.id, input, null, value => {
      Object.assign(row, project(value))
      return 1
    })
  }

  function childList(row, service, api, input, collection, project, {
    endpoint = row.region, emptyAllowed = false,
  } = {}) {
    return () => check(row.region, endpoint, service, api, row.id, input, collection, result =>
      project(result), { emptyAllowed })
  }

  await parallel([
    ...configuredRegions.flatMap(region => [...regional, ...regionalExtensions].map(spec => scan(region, region, spec))),
    ...[
      ...global,
      ['预算规则', 'budgets', 'describe-budgets', 'Budgets', 'BudgetName', 'BudgetType TimeUnit BudgetLimit.Amount BudgetLimit.Unit', { AccountId: account }],
      ['公有 ECR 仓库', 'ecr-public', 'describe-repositories', 'repositories', 'repositoryName', 'repositoryArn createdAt'],
    ].map(spec => scan(globalLabel, globalRegion, spec)),
  ])

  function setBucketRegion(row, location) {
    row.region = location === 'EU' ? 'eu-west-1' : location || globalRegion
    row.outsideRegion = !configuredRegions.includes(row.region)
  }
  const detailJobs = []
  for (const row of [...resources]) {
    const { kind, region, id } = row
    if (kind === 'S3 桶') {
      if (row.BucketRegion) setBucketRegion(row, row.BucketRegion)
      else {
        // A bucket with an unverified location must never become a review target.
        row.outsideRegion = true
        detailJobs.push(enrich(row, 's3api', 'get-bucket-location', { Bucket: id, ExpectedBucketOwner: account }, value => {
          requireState(Object.hasOwn(value, 'LocationConstraint'), 'INVALID_INVENTORY_BUCKET_LOCATION')
          setBucketRegion(row, value.LocationConstraint)
          return {}
        }, home))
      }
    } else if (kind === 'KMS 密钥') {
      detailJobs.push(enrich(row, 'kms', 'describe-key', { KeyId: id }, ({ KeyMetadata: key }) => ({
        manager: key.KeyManager, status: key.KeyState, deletionAt: key.DeletionDate, createdAt: key.CreationDate,
      })))
    } else if (kind === 'ECR 仓库') {
      detailJobs.push(childList(row, 'ecr', 'describe-images', { repositoryName: id }, 'imageDetails', images => {
        const imageDigests = images.map(image => image.imageDigest)
        requireState(imageDigests.every(nonempty), 'INVALID_INVENTORY_IMAGE_DIGEST')
        Object.assign(row, { imageCount: images.length, imageSizeSum: images.reduce((sum, image) => sum + (image.imageSizeInBytes ?? 0), 0), imageDigests })
        return images.length
      }))
    } else if (kind === 'DynamoDB 表') {
      detailJobs.push(enrich(row, 'dynamodb', 'describe-table', { TableName: id }, ({ Table: table }) => ({
        status: table.TableStatus, mode: table.BillingModeSummary?.BillingMode ?? 'PROVISIONED',
        size: table.TableSizeBytes, itemCount: table.ItemCount, arn: table.TableArn, tableId: table.TableId,
      })))
    } else if (kind === '备份库') {
      detailJobs.push(childList(row, 'backup', 'list-recovery-points-by-backup-vault', { BackupVaultName: id }, 'RecoveryPoints', points => {
        resources.push(...points.map(point => record(region, '备份恢复点', point.RecoveryPointArn, {
          ResourceArn: point.ResourceArn, Status: point.Status, BackupSizeInBytes: point.BackupSizeInBytes, CreatedAt: point.CreationDate,
        })))
        return points.length
      }))
    } else if (kind === 'Route 53 托管区') {
      detailJobs.push(childList(row, 'route53', 'list-resource-record-sets', { HostedZoneId: id.replace('/hostedzone/', '') }, 'ResourceRecordSets', dns => {
        resources.push(...dns.map(item => record(region, 'DNS 记录',
          [id, item.Name, item.Type, item.SetIdentifier].filter(nonempty).join(' '), {
            zone: id, recordName: item.Name, recordType: item.Type, route: item.AliasTarget?.DNSName, routingId: item.SetIdentifier,
          })))
        return dns.length
      }, { endpoint: globalRegion }))
    } else if (kind === '负载均衡器') {
      detailJobs.push(childList(row, 'elbv2', 'describe-listeners', { LoadBalancerArn: row.LoadBalancerArn }, 'Listeners', listeners => {
        resources.push(...listeners.map(listener => record(region, '负载均衡监听器', listener.ListenerArn,
          { loadBalancer: id, protocol: listener.Protocol, port: listener.Port })))
        return listeners.length
      }))
    } else if (kind === '事件总线' && id !== 'default') {
      detailJobs.push(scan(region, region, ['事件规则', 'events', 'list-rules', 'Rules', 'Name',
        'Arn Name EventBusName State ScheduleExpression', { EventBusName: id }], {}, id))
    } else if (kind === 'ECS 集群') {
      for (const [child, api, path] of [
        ['ECS 服务', 'list-services', 'serviceArns'], ['ECS 运行或期望运行任务', 'list-tasks', 'taskArns'],
        ['ECS 容器实例', 'list-container-instances', 'containerInstanceArns'],
      ]) detailJobs.push(scan(region, region, [child, 'ecs', api, path, '', '', { cluster: id }], { clusterArn: id }, id))
    } else if (kind === 'Resource Explorer 索引' && row.State === 'ACTIVE') {
      detailJobs.push(enrich(row, 'resource-explorer-2', 'get-default-view', {}, value => ({ defaultViewArn: value.ViewArn })))
    } else if (kind === 'CloudFormation 栈') {
      detailJobs.push(childList(row, 'cloudformation', 'list-stack-resources', { StackName: row.StackId }, 'StackResourceSummaries', members => {
        row.liveMembers = members.filter(member => member.ResourceStatus !== 'DELETE_COMPLETE')
          .map(member => ({ logical: member.LogicalResourceId, type: member.ResourceType, physical: member.PhysicalResourceId, status: member.ResourceStatus }))
        return row.liveMembers.length
      }))
    } else if (kind === 'ACM 证书') {
      detailJobs.push(enrich(row, 'acm', 'describe-certificate', { CertificateArn: id }, ({ Certificate: certificate }) => ({
        inUseBy: certificate.InUseBy, DomainName: certificate.DomainName, Status: certificate.Status, sans: certificate.SubjectAlternativeNames,
      })))
    } else if (kind === '网络接口') {
      detailJobs.push(enrich(row, 'ec2', 'describe-network-interfaces', { NetworkInterfaceIds: [id] }, value => {
        const details = value.NetworkInterfaces?.find(entry => entry.NetworkInterfaceId === id)
        requireState(details, 'INVALID_INVENTORY_NETWORK_INTERFACE')
        return { desc: details.Description, securityGroups: details.Groups?.map(group => group.GroupId), requester: details.RequesterId }
      }))
    } else if (kind === '目标组') {
      detailJobs.push(enrich(row, 'elbv2', 'describe-target-health', { TargetGroupArn: row.TargetGroupArn }, value => ({
        registeredTargets: value.TargetHealthDescriptions?.map(item => ({ state: item.TargetHealth?.State, target: item.Target?.Id })),
      })))
    } else if (kind === 'HTTP/WebSocket API') {
      detailJobs.push(childList(row, 'apigatewayv2', 'get-stages', { ApiId: id }, 'Items', stages => {
        row.stages = stages.map(stage => stage.StageName)
        return stages.length
      }, { emptyAllowed: true }))
      detailJobs.push(childList(row, 'apigatewayv2', 'get-integrations', { ApiId: id }, 'Items', integrations => {
        row.integrations = integrations.map(link => ({ id: link.IntegrationId, type: link.IntegrationType,
          connection: link.ConnectionId, connectionType: link.ConnectionType,
          targetArn: /^arn:aws:[a-z0-9-]+:[a-z0-9-]*:\d{12}:[\w.:/-]+$/.test(link.IntegrationUri ?? '') ? link.IntegrationUri : undefined }))
        return integrations.length
      }, { emptyAllowed: true }))
    } else if (kind === 'API 自定义域名') {
      detailJobs.push(childList(row, 'apigatewayv2', 'get-api-mappings', { DomainName: id }, 'Items', mappings => {
        row.mappings = mappings.map(item => ({ api: item.ApiId, stage: item.Stage }))
        return mappings.length
      }, { emptyAllowed: true }))
    }
  }
  await parallel(detailJobs)

  const foundRefs = resources.filter(row => row.defaultViewArn || row.kind === 'S3 桶' && !row.outsideRegion)
  await parallel(foundRefs.map(row => row.kind === 'S3 桶'
    ? enrich(row, 's3api', 'get-bucket-versioning', { Bucket: row.id, ExpectedBucketOwner: account },
      value => ({ versioning: value.Status ?? 'Unversioned' })) :
    childList(row, 'resource-explorer-2', 'list-resources', {
      ViewArn: row.defaultViewArn, Filters: { FilterString: 'region:' + row.region },
    }, 'Resources', found => {
      const projected = found.filter(entry => nonempty(entry.Arn) && !entry.Arn.startsWith('arn:aws:payments:'))
        .map(entry => record(row.region, 'Resource Explorer 资源索引', entry.Arn, { service: entry.Service, type: entry.ResourceType }))
      resources.push(...projected)
      return projected.length
    })))

  const reconciliationJobs = []
  const slatedClusters = new Set()
  const indexedScopes = new Set()
  for (const row of [...resources]) {
    const { region, kind, id, type } = row
    const clusterPrefix = `arn:aws:ecs:${region}:${account}:cluster/`
    if ((kind === 'ECS 集群' || kind === '带标签资源索引') && id.startsWith(clusterPrefix) && !slatedClusters.has(id)) {
      slatedClusters.add(id)
      reconciliationJobs.push(() => check(region, region, 'ecs', 'describe-clusters', id, { clusters: [id] }, null, value => {
        requireState(Array.isArray(value.clusters) && Array.isArray(value.failures) &&
          (value.clusters.length === 1 && value.clusters[0].clusterArn === id && !value.failures.length ||
            !value.clusters.length && value.failures.length === 1 && value.failures[0].arn === id && value.failures[0].reason === 'MISSING'),
        'INVALID_INVENTORY_CLUSTER')
        const prior = resources.find(item => item.kind === 'ECS 集群' && item.id === id && item.region === region)
        if (value.clusters.length) {
          const cluster = value.clusters[0]
          const info = { status: cluster.status, running: cluster.runningTasksCount, pending: cluster.pendingTasksCount,
            activeServices: cluster.activeServicesCount, registered: cluster.registeredContainerInstancesCount }
          if (prior) Object.assign(prior, info)
          else resources.push(record(region, 'ECS 集群', id, info))
        } else if (prior) {
          resources.splice(resources.indexOf(prior), 1)
        }
        return value.clusters.length
      }))
    }
    const indexed = {
      'ec2:elastic-ip': ['ec2', 'describe-addresses', 'AllocationIds', 'Addresses', 'AllocationId',
        '弹性 IP', 'InvalidAllocationID.NotFound', 'elastic-ip/'],
      'rds:snapshot': ['rds', 'describe-db-snapshots', 'DBSnapshotIdentifier', 'DBSnapshots', 'DBSnapshotIdentifier',
        'RDS 实例快照', 'DBSnapshotNotFound', 'snapshot:'],
      'rds:cluster-snapshot': ['rds', 'describe-db-cluster-snapshots', 'DBClusterSnapshotIdentifier', 'DBClusterSnapshots', 'DBClusterSnapshotIdentifier',
        'RDS 集群快照', 'DBClusterSnapshotNotFoundFault', 'cluster-snapshot:'],
    }[type]
    if (!indexed || indexedScopes.has(id)) continue
    const [service, api, field, collection, key, targetKind, missing, path] = indexed
    const prefix = `arn:aws:${service}:${region}:${account}:${path}`
    if (!id.startsWith(prefix) || !nonempty(id.slice(prefix.length))) continue
    indexedScopes.add(id)
    const physicalId = id.slice(prefix.length)
    if (resources.some(item => item.kind === targetKind && item.region === region && item.id === physicalId)) continue
    reconciliationJobs.push(() => check(region, region, service, api, physicalId,
      { [field]: field === 'AllocationIds' ? [physicalId] : physicalId }, collection, found => {
        requireState(found.length <= 1 && (!found.length || found[0][key] === physicalId), 'INVALID_INVENTORY_RECONCILIATION')
        for (const item of found) resources.push(record(region, targetKind, physicalId, {
          Status: item.Status, PublicIp: item.PublicIp, AssociationId: item.AssociationId,
          SnapshotType: item.SnapshotType, SnapshotCreateTime: item.SnapshotCreateTime, AllocatedStorage: item.AllocatedStorage,
        }))
        return found.length
      }, { absentCodes: absenceCodes(missing) }))
  }
  await parallel(reconciliationJobs)

  const byResource = new Map()
  const conflicting = new Set()
  for (const row of resources) {
    const key = JSON.stringify([row.region, row.kind, row.id])
    const existing = byResource.get(key)
    if (existing && JSON.stringify(existing) !== JSON.stringify(row)) {
      conflicting.add(key)
      checks.push({ region: row.region, service: 'inventory', api: 'identity-reconciliation', scope: row.id,
        state: 'unconfirmed', code: 'DUPLICATE_INVENTORY_RESOURCE', requests: 0 })
    } else if (!existing) byResource.set(key, row)
  }
  return {
    account, profile, principalArn, regions: configuredRegions, startedAt, observedAt: now(), phase: 'reconciled',
    requests, awsWrites: 0,
    resources: [...byResource].filter(([key]) => !conflicting.has(key)).map(([, row]) => row),
    checks,
  }
}
